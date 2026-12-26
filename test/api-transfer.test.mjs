//輸入與結果之傳輸、保留名稱、讀不到之opt.funcs、過濾結果之取用: 以真實WebSocket連線, 只連127.0.0.1
//規則帳本: sgud/rule/rulebook.md
import assert from 'assert/strict'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import { openWs, settle, spyEvem } from './tools/comorWsTools.mjs'
import { TAG, defer, closeAll, mkSink, newServer, lib, client, spyCreate, assertCallErr } from './tools/comorWsLib.mjs'


let REMOTE = 'W_COMOR_REMOTE_ERROR'
let FIND = { output: { err: 'can not find function' }, reject: true }
let SER = 'can not serialize output'
let RESERVED = `[${TAG}] opt.funcs.getFuncs is ignored, getFuncs is a reserved name`


//raw, 不經本套件使用者端之連線, rpc(func, input)回傳該次回覆去掉_id者
async function raw(l) {
    let c = await openWs(l.port, 'u')
    defer(() => c.close())
    c.rpc = async function(func, input) {
        return (await c.ask({ token: 'u', func, input })).rest
    }
    return c
}


//genToJSON, 帶toJSON之物件與其執行次數: fn收到該次之鍵名與次序(1起)
function genToJSON(fn) {
    let r = { n: 0, v: null }
    r.v = {
        toJSON: function(k) {
            r.n++
            return fn(k, r.n)
        },
    }
    return r
}


describe('api-transfer', function() {
    this.timeout(60000)

    afterEach(closeAll)


    describe('函數之結果: 只序列化一次, 無法傳輸者以固定訊息失敗', function() {

        //列: [案名, toJSON, 使用者端所得(null為失敗)]
        let rows = [
            ['依鍵名回傳, 單獨序列化時有值而作為回覆時為undefined', (k) => k === '' ? 'preview' : undefined, null],
            ['首次有值而其後不同', (k, n) => `v${n}`, { v: 'v1' }],
            ['首次有值而其後為undefined', (k, n) => n === 1 ? 'v1' : undefined, { v: 'v1' }],
            ['首次為undefined而其後有值', (k, n) => n === 1 ? undefined : 'v2', null],
            ['恆為undefined', () => undefined, null],
            ['為函數', () => () => 1, null],
            ['為null', () => null, { v: null }],
            ['拋錯', () => {
                throw new Error('toJSON')
            }, null],
        ]
        for (let [name, fn, want] of rows) {
            it(`toJSON${name}: ${want === null ? '以固定訊息失敗' : `得${JSON.stringify(want.v)}`}, toJSON恰執行一次, 回覆恰一則`, async function() {
                let made = []
                let l = await lib({
                    funcs: {
                        f: () => {
                            let r = genToJSON(fn)
                            made.push(r)
                            return r.v
                        },
                    },
                })
                let r = await raw(l)
                assert.deepEqual(await r.rpc('f', null), want === null ? { output: { err: SER }, reject: true } : { output: want.v })
                let s = await settle((await (await client(l.url)).pm).f(null))
                if (want === null) {
                    assertCallErr(s, REMOTE, SER)
                }
                else {
                    assert.deepEqual(s, { state: 'resolved', value: want.v })
                }
                assert.deepEqual(made.map((v) => v.n), [1, 1])
                assert.equal(r.msgs.length, 1)
            })
        }

        for (let [name, get] of [['函數', () => () => 1], ['類別', () => class {}], ['Symbol', () => Symbol('a')], ['BigInt', () => 10n]]) {
            it(`結果為${name}: 以固定訊息失敗, 其後之呼叫正常(回傳undefined者得undefined)`, async function() {
                let l = await lib({ funcs: { f: () => get(), ok: () => undefined } })
                let wo = await (await client(l.url)).pm
                assertCallErr(await settle(wo.f(null)), REMOTE, SER)
                assert.deepEqual(await settle(wo.ok(null)), { state: 'resolved', value: undefined })
                assert.deepEqual(await (await raw(l)).rpc('ok', null), {})
            })
        }

    })


    describe('輸入: 序列化後消失者不送出', function() {

        let gone = [
            ['函數', () => () => 1],
            ['類別', () => class {}],
            ['Symbol', () => Symbol('a')],
            ['toJSON回傳undefined之物件', () => ({ toJSON: () => undefined })],
            ['toJSON回傳函數之物件', () => ({ toJSON: () => () => 1 })],
            ['toJSON只於單獨序列化時有值之物件', () => ({ toJSON: (k) => k === '' ? 'preview' : undefined })],
        ]
        it('以W_COMOR_INVALID_INPUT與固定訊息拒絕, 伺服器端執行0次, 不留等待回覆之登記, 其後之呼叫正常', async function() {
            let spy = spyEvem()
            defer(spy.restore)
            let got = []
            let l = await lib({ funcs: { f: (...args) => got.push(args) } })
            let wo = await (await client(l.url)).pm
            for (let [name, get] of gone) {
                assertCallErr(await settle(wo.f(get())), 'W_COMOR_INVALID_INPUT', 'can not serialize input')
                assert.deepEqual(spy.leftover(), [], name)
            }
            assert.equal(await wo.f('ok'), 1)
            assert.deepEqual(got, [['ok']])
        })

        it('toJSON恰執行一次, 送出者即該次所得', async function() {
            let l = await lib({ funcs: { f: (v) => v } })
            let wo = await (await client(l.url)).pm
            let r = genToJSON((k, n) => `v${n}`)
            assert.equal(await wo.f(r.v), 'v1')
            assert.equal(r.n, 1)
        })

        it('對照: 明給undefined、未給、null與toJSON回傳null者皆以null送出而照常執行; 內層消失者依JSON之規則', async function() {
            let got = []
            let l = await lib({
                funcs: {
                    f: (...args) => {
                        got.push(args)
                        return 1
                    },
                },
            })
            let wo = await (await client(l.url)).pm
            for (let args of [[undefined], [], [null], [{ toJSON: () => null }], [{ a: undefined, b: () => 1 }], [[undefined, () => 1]]]) {
                assert.equal(await wo.f(...args), 1)
            }
            assert.deepEqual(got, [[null], [null], [null], [null], [{}], [[null, null]]])
        })

        it('序列化途中由輸入之toJSON呼叫close者: 不論序列化之結果為何皆以W_COMOR_CLOSED拒絕, 伺服器端執行0次', async function() {
            for (let v of ['value', undefined]) {
                let n = 0
                let l = await lib({ funcs: { f: () => ++n } })
                let { pm } = await client(l.url)
                let wo = await pm
                let s = settle(wo.f({
                    toJSON: () => {
                        pm.close()
                        return v
                    },
                }))
                assertCallErr(await s, 'W_COMOR_CLOSED', 'client is closed, can not call: f')
                await pm.close()
                assert.equal(n, 0)
            }
        })

    })


    describe('getFuncs為保留名稱', function() {

        for (let debug of [undefined, true]) {
            it(`opt.funcs含getFuncs(debug為${debug}): 啟動時提示恰一次, 不列入名單、不交給filterFuncs亦不可由其加入, 該函數不執行, 其餘照常`, async function() {
                let called = 0
                let given = []
                let sink = mkSink()
                let l = await lib({
                    debug,
                    funcs: { getFuncs: () => ++called, f: () => 'ok' },
                    filterFuncs: (token, funcs) => {
                        given.push(funcs)
                        return ['getFuncs', ...funcs]
                    },
                    funLog: sink.fn,
                })
                assert.deepEqual([sink.msgs, sink.infos, sink.errs], [[RESERVED], [{ fn: TAG, reason: 'reservedName' }], [undefined]])
                let r = await raw(l)
                assert.deepEqual((await r.rpc('getFuncs', null)).output, { sys: 'sys', funcs: ['f'] })
                let wo = await (await client(l.url)).pm
                assert.deepEqual(Object.keys(wo), ['f'])
                assert.equal(await wo.f(null), 'ok')
                assert.deepEqual(given, [['f'], ['f'], ['f']])
                assert.equal(called, 0)
                assert.equal(sink.msgs.length, 1)
            })
        }

        it('只有getFuncs者名單為空; 沒有此名稱、其值不是函數、只是含此字樣之名稱者不提示', async function() {
            let sink = mkSink()
            let l = await lib({ funcs: { getFuncs: () => 1 }, funLog: sink.fn })
            assert.deepEqual((await (await raw(l)).rpc('getFuncs', null)).output.funcs, [])
            assert.deepEqual(sink.msgs, [RESERVED])
            for (let [funcs, names] of [[{ f: () => 1 }, ['f']], [{ getFuncs: 5, f: () => 1 }, ['f']], [{ 'a.getFuncs': () => 1, 'getFuncs.a': () => 1 }, ['a.getFuncs', 'getFuncs.a']], [undefined, []]]) {
                let sink = mkSink()
                let l = await lib({ funcs, funLog: sink.fn })
                assert.deepEqual((await (await raw(l)).rpc('getFuncs', null)).output.funcs, names)
                assert.deepEqual(sink.msgs, [])
            }
        })

        it('未給funLog者以console.warn輸出同一提示恰一次', async function() {
            let warn = console.warn
            let got = []
            console.warn = (...args) => got.push(args)
            try {
                await lib({ funLog: undefined, funcs: { getFuncs: () => 1 } })
            }
            finally {
                console.warn = warn
            }
            assert.deepEqual(got, [[RESERVED, { fn: TAG, reason: 'reservedName' }]])
        })

        it('提示早於建立伺服器; 選項無效而拒絕者不提示', async function() {
            let spy = spyCreate()
            defer(spy.restore)
            let seen = []
            await lib({ funcs: { getFuncs: () => 1 }, funLog: () => seen.push(spy.n) })
            let sink = mkSink()
            await assert.rejects(newServer({ port: 'x', authenticate: () => true, funcs: { getFuncs: () => 1 }, funLog: sink.fn }))
            assert.deepEqual([seen, sink.msgs], [[0], []])
        })

    })


    describe('opt.funcs讀不到者拒絕', function() {

        //列: [案名, 取得opt]
        let boom = () => {
            throw new Error('MARK')
        }
        let revoked = Proxy.revocable({}, {})
        revoked.revoke()
        let rows = [
            ['為已撤銷之Proxy', () => ({ funcs: revoked.proxy })],
            ['為取原型即拋錯之Proxy', () => ({ funcs: new Proxy({}, { getPrototypeOf: boom }) })],
            ['之存取器拋錯', () => Object.defineProperty({}, 'funcs', { enumerable: true, get: boom })],
            ['為列舉即拋錯之Proxy', () => ({ funcs: new Proxy({}, { ownKeys: boom }) })],
        ]
        for (let [name, getOpt] of rows) {
            it(`opt.funcs${name}: 以固定訊息reject, 不建立伺服器, 不輸出任何提示`, async function() {
                let sink = mkSink()
                let spy = spyCreate()
                defer(spy.restore)
                let p = newServer(Object.assign(getOpt(), { funLog: sink.fn, host: '127.0.0.1', port: 0 }))
                defer(() => p.then((srv) => srv.close(), () => {}))
                await assert.rejects(p, { message: 'invalid opt.funcs: must be a readable object' })
                assert.equal(spy.n, 0)
                assert.deepEqual(sink.msgs, [])
            })
        }

        it('對照: 讀得到而不是一般物件者(陣列、類別實例、Map、函數、數字、字串、布林)視為未給而啟動, debug為true時各警告一次', async function() {
            let f = () => 1
            for (let funcs of [[f], new (class {
                f = f
            })(), new Map([['f', f]]), f, 5, 'x', true, new Proxy([f], {})]) {
                getOptReader.resetWarned()
                let sink = mkSink()
                let l = await lib({ funcs, debug: true, funLog: sink.fn })
                assert.deepEqual((await (await raw(l)).rpc('getFuncs', null)).output.funcs, [])
                assert.deepEqual(sink.msgs, [`[${TAG}] invalid opt.funcs: must be a plain object, using default none`])
            }
        })

        it('對照: 可讀之Proxy照用', async function() {
            let l = await lib({ funcs: new Proxy({ f: () => 'ok' }, {}) })
            assert.equal((await (await raw(l)).rpc('f', null)).output, 'ok')
        })

    })


    describe('filterFuncs之結果為陣列者, 只取其元素, 不呼叫該陣列自身之方法', function() {

        class Mine extends Array {
            filter() {
                return ['f', 'g']
            }
        }
        let rows = [
            ['沒有filter方法', () => Object.assign(['f'], { filter: undefined })],
            ['原型為null', () => Object.setPrototypeOf(['f'], null)],
            ['filter方法被改寫', () => Object.assign(['f'], { filter: () => ['f', 'g'] })],
            ['子類別改寫filter方法', () => Mine.from(['f'])],
            ['含重複以外之其他元素與空位', () => ['ghost', 1, null, undefined, {}, , 'f']], // eslint-disable-line no-sparse-arrays
        ]
        for (let [name, filterFuncs] of rows) {
            it(`${name}: 名單恰為其中可用者, 未列者不可呼叫, 不留紀錄`, async function() {
                let sink = mkSink()
                let called = 0
                let l = await lib({ filterFuncs, funcs: { f: () => 'ok', g: () => ++called }, funLog: sink.fn })
                let r = await raw(l)
                assert.deepEqual((await r.rpc('getFuncs', null)).output, { sys: 'sys', funcs: ['f'] })
                assert.equal((await r.rpc('f', null)).output, 'ok')
                assert.deepEqual(await r.rpc('g', null), FIND)
                assert.deepEqual([called, sink.msgs], [0, []])
            })
        }

    })

})
