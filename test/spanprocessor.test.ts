import { ROOT_CONTEXT, Span, trace, TraceFlags } from '@opentelemetry/api'
import { ExportResult, ExportResultCode } from '@opentelemetry/core'
import { ReadableSpan } from '@opentelemetry/sdk-trace-base'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { afterEach, describe, expect, it } from 'vitest'

import { instrument } from '../src/sdk'
import { BatchTraceSpanProcessor } from '../src/spanprocessor'

const TRACE_ID = 'a'.repeat(32)
const UNSAMPLED_PARENT = `00-${TRACE_ID}-${'b'.repeat(16)}-00`

let exported: string[] = []
let exportResult: ExportResult = { code: ExportResultCode.SUCCESS }
const processor = new BatchTraceSpanProcessor({
	export: (spans: ReadableSpan[], callback) => {
		exported.push(...spans.map((span) => span.name))
		callback(exportResult)
	},
	shutdown: async () => {},
})
const retainedTraces = () => Object.keys(processor['traces'])

type Env = { run: (ctx: ExecutionContext) => Promise<void> }
const worker = instrument<Env, unknown, unknown>(
	{
		async fetch(_request, env, ctx) {
			await env.run(ctx)
			return new Response('ok')
		},
	},
	{ spanProcessors: processor, service: { name: 'test' } },
)

function invoke(run: Env['run'], headers: HeadersInit = {}) {
	const ctx = createExecutionContext()
	const request = new Request<unknown, IncomingRequestCfProperties>('https://example.com/', { headers })
	const response = Promise.resolve(worker.fetch!(request, { run }, ctx))
	return { response, finished: response.catch(() => {}).then(() => waitOnExecutionContext(ctx)) }
}

function startChildSpan(name: string) {
	trace.getTracer('test').startActiveSpan(name, (span) => span.end())
}

function createGate() {
	let open = () => {}
	const opened = new Promise<void>((resolve) => (open = resolve))
	return { open, opened }
}

afterEach(() => {
	exported = []
	exportResult = { code: ExportResultCode.SUCCESS }
})

describe('BatchTraceSpanProcessor', () => {
	it('releases the trace of a finished invocation', async () => {
		await invoke(async () => startChildSpan('child')).finished

		expect(exported).toEqual(['fetchHandler GET', 'child'])
		expect(retainedTraces()).toEqual([])
	})

	it('releases the trace when the handler throws', async () => {
		const { response, finished } = invoke(async () => {
			throw new Error('handler failed')
		})

		await expect(response).rejects.toThrow('handler failed')
		await finished

		expect(exported).toEqual(['fetchHandler GET'])
		expect(retainedTraces()).toEqual([])
	})

	it('releases the trace when the export fails', async () => {
		exportResult = { code: ExportResultCode.FAILED, error: new Error('collector is down') }

		await invoke(async () => {}).finished

		expect(retainedTraces()).toEqual([])
	})

	it('releases the trace when the handler leaves a span open', async () => {
		await invoke(async () => {
			trace.getTracer('test').startSpan('left open')
		}).finished

		expect(exported).toEqual(['fetchHandler GET', 'left open'])
		expect(retainedTraces()).toEqual([])
	})

	it('keeps the tail sampling decision for waitUntil work', async () => {
		const { response, finished } = invoke(
			async (ctx) => {
				ctx.waitUntil(scheduler.wait(20).then(() => startChildSpan('background')))
				throw new Error('samples the trace')
			},
			{ traceparent: UNSAMPLED_PARENT },
		)

		await expect(response).rejects.toThrow('samples the trace')
		await finished

		expect(exported).toEqual(['fetchHandler GET', 'background'])
		expect(retainedTraces()).toEqual([])
	})

	it('keeps the tail sampling decision until the last invocation of a shared trace is done', async () => {
		const headers = { traceparent: UNSAMPLED_PARENT }
		const second = createGate()
		const third = createGate()

		const failing = invoke(async () => {
			await scheduler.wait(5)
			throw new Error('samples the trace')
		}, headers)
		const secondInvocation = invoke(() => second.opened, headers)
		const thirdInvocation = invoke(async () => {
			await third.opened
			startChildSpan('late child')
		}, headers)
		await failing.finished
		second.open()
		await secondInvocation.finished
		expect(retainedTraces()).toEqual([TRACE_ID])
		third.open()
		await thirdInvocation.finished

		expect(exported).toContain('late child')
		expect(retainedTraces()).toEqual([])
	})

	// A Durable Object in the same isolate can still work on the trace of a finished handler.
	it('exports a span that is still open when the last invocation is done', async () => {
		const span = {
			name: 'durable object',
			spanContext: () => ({ traceId: TRACE_ID, spanId: 'c'.repeat(16), traceFlags: TraceFlags.SAMPLED }),
		} as unknown as Span & ReadableSpan

		processor.retainTrace(TRACE_ID)
		processor.onStart(span, ROOT_CONTEXT)
		processor.releaseTrace(TRACE_ID)
		processor.onEnd(span)
		await processor.forceFlush(TRACE_ID)

		expect(exported).toEqual(['durable object'])
	})
})
