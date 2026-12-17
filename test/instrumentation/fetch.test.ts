import { context, trace } from '@opentelemetry/api'
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base'
import { beforeEach, describe, expect, it } from 'vitest'

import { parseConfig, setConfig } from '../../src/config'
import { AsyncLocalStorageContextManager } from '../../src/context'
import { instrumentClientFetch } from '../../src/instrumentation/fetch'

const exporter = new InMemorySpanExporter()
trace.setGlobalTracerProvider(new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }))
context.setGlobalContextManager(new AsyncLocalStorageContextManager())

/** Checks its receiver like the native `fetch` of the Workers runtime does. */
async function nativeFetch(this: unknown): Promise<Response> {
	if (this !== undefined && this !== globalThis) {
		throw new TypeError('Illegal invocation: function called with incorrect `this` reference.')
	}
	return new Response('ok')
}

describe('instrumentClientFetch', () => {
	beforeEach(() => exporter.reset())

	it('traces a bound fetch that is called as a method of another object', async () => {
		const instrumentedFetch = instrumentClientFetch(nativeFetch as typeof fetch, (config) => config.fetch)
		const sdk = { fetchFn: instrumentedFetch.bind(globalThis) }
		const config = parseConfig({ exporter, service: { name: 'test' } })

		const response = await context.with(setConfig(config), () => sdk.fetchFn('https://example.com/'))

		expect(await response.text()).toBe('ok')
		expect(exporter.getFinishedSpans().map((span) => span.name)).toEqual(['fetch GET example.com'])
	})
})
