import { describe, it, expect } from 'vitest'

import { isWrapped, isProxyable, wrap, unwrap, passthroughGet } from '../src/wrap'

describe('wrap', () => {
	it('isWrapped', () => {
		const unwrapped = { foo: 'bar' }
		const wrapped = wrap(unwrapped, {})
		expect(isWrapped(unwrapped)).toBe(false)
		expect(isWrapped(wrapped)).toBe(true)
	})

	it('isProxyable', () => {
		expect(isProxyable(null)).toBe(false)
		expect(isProxyable({})).toBe(true)
		expect(isProxyable(() => {})).toBe(true)
	})

	it('wrap', () => {
		const unwrapped = { foo: 'bar', baz: 'qux' }
		const wrapped = wrap(unwrapped, {
			get(target, prop) {
				if (prop === 'foo') {
					return 'baz'
				}
				return passthroughGet(target, prop)
			},
		})
		expect(wrapped.foo).toBe('baz')
		expect(wrapped.baz).toBe('qux')
		expect(unwrap(wrapped)).toBe(unwrapped)
	})

	it('unwrap', () => {
		const unwrapped = { foo: 'bar' }
		const wrapped = wrap(unwrapped, {})
		expect(unwrap(wrapped)).toBe(unwrapped)
	})

	it('passes the bound receiver and arguments to the apply handler', () => {
		const calls: { thisArg: unknown; args: unknown[] }[] = []
		const wrapped = wrap(function (this: unknown, ..._args: string[]) {}, {
			apply(_target, thisArg, args) {
				calls.push({ thisArg, args })
			},
		})
		const receiver = {}
		const sdk = { call: wrapped.bind(receiver, 'bound') }

		sdk.call('called')

		expect(calls).toHaveLength(1)
		expect(calls[0]!.thisArg).toBe(receiver)
		expect(calls[0]!.args).toEqual(['bound', 'called'])
	})

	it('unwraps a bound function to the bound original', () => {
		let instrumentedCalls = 0
		const wrapped = wrap(
			function (this: { name: string }, greeting: string, mark: string) {
				return `${greeting} ${this.name}${mark}`
			},
			{
				apply(target, thisArg, args) {
					instrumentedCalls++
					return Reflect.apply(target, thisArg, args)
				},
			},
		)
		const bound = wrapped.bind({ name: 'worker' }, 'hello')

		expect(isWrapped(bound)).toBe(true)
		expect(unwrap(bound)('!')).toBe('hello worker!')
		expect(instrumentedCalls).toBe(0)
		expect(bound('?')).toBe('hello worker?')
		expect(instrumentedCalls).toBe(1)
	})
})
