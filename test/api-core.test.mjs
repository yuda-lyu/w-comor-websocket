//與共用核心(w-comor-core)之接線: 各檢查函數每則請求之呼叫次數、提示、連線變更通知之失敗、沒有output之回覆、交給opt.error之連線錯誤
//規則帳本: sgud/rule/rulebook.md W15、C12; rulebook_server.md W5、W7
import assert from 'assert/strict'
import http from 'http'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import { TAG, closeAll, defer, mkSink, lib, client } from './tools/comorWsLib.mjs'
import { HOST, openWs, waitUntil, watchUnhandled, startFixture, closeFixtures } from './tools/comorWsTools.mjs'


//boom
function boom() {
    throw new Error('SECRET')
}


//NIL, 不是錯誤物件之拋出值
let NIL = null


//refuse, 起一個對升級皆回status之HTTP伺服器, 回傳其網址
async function refuse(status) {
    let hs = http.createServer()
    hs.on('upgrade', (req, sock) => {
        sock.on('error', () => {})
        sock.end(`HTTP/1.1 ${status} Refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)
    })
    await new Promise((resolve) => hs.listen(0, HOST, resolve))
    defer(() => {
        hs.closeAllConnections()
        hs.close()
    })
    return `ws://${HOST}:${hs.address().port}`
}


describe('api-core', function() {

    beforeEach(function() {
        getOptReader.resetWarned()
    })

    afterEach(async function() {
        await closeAll()
        await closeFixtures()
    })


    it('握手驗證一次; 每則請求依序驗證、過濾各一次, 呼叫函數者另取得呼叫者一次, 取名單者不取得呼叫者', async function() {
        let log = []
        let l = await lib({
            authenticate: (token) => log.push(`a ${token}`) > 0,
            filterFuncs: (token, names) => {
                log.push(`f ${token}`)
                return names
            },
            getUserIdByToken: (token) => {
                log.push(`u ${token}`)
                return 'id'
            },
            funcs: { who: (input, ctx) => ctx },
        })
        let r = await openWs(l.port, 'join')
        defer(r.close)
        assert.deepEqual(log, ['a join'])
        for (let [func, want] of [['who', ['a tk', 'f tk', 'u tk']], ['getFuncs', ['a tk', 'f tk']], ['none', ['a tk', 'f tk']]]) {
            log.length = 0
            await r.rpc(func, null, 'tk')
            assert.deepEqual(log, want, func)
        }
    })


    it('未設驗證之提示恰一次, 於開始監聽之前, 不因連線與請求而再輸出', async function() {
        let sink = mkSink()
        let l = await lib({ authenticate: undefined, getUserIdByToken: () => 'id', funLog: sink.fn, funcs: { f: () => 1 } })
        assert.deepEqual(sink.infos, [{ fn: TAG, reason: 'noAuthenticate' }])
        let r = await openWs(l.port)
        defer(r.close)
        await r.rpc('f', null)
        assert.equal(sink.msgs.length, 1)
    })


    //列: [案名, opt.onClientChange, 錯誤類型(不是錯誤物件者不查)]
    for (let [name, onClientChange, errType] of [
        ['同步拋錯', boom, 'Error'],
        ['拒絕', async () => boom(), 'Error'],
        ['回傳只有then之物件而拒絕', () => ({ then: (resolve, reject) => reject(new TypeError('SECRET')) }), 'TypeError'],
        ['以null拒絕', () => Promise.reject(null), undefined],
        ['拋出null', () => {
            throw NIL
        }, undefined],
    ]) {
        it(`opt.onClientChange${name}: 連線與請求照常, 每次通知留一筆紀錄, 沒有未處理之拒絕`, async function() {
            let w = watchUnhandled()
            let sink = mkSink()
            let n = 0
            try {
                let l = await lib({ onClientChange, funLog: sink.fn, funcs: { f: () => 1 } })
                for (let i = 1; i <= 2; i++) {
                    let r = await openWs(l.port)
                    assert.equal((await r.rpc('f', null)).output, 1)
                    r.close()
                    await waitUntil(() => sink.msgs.length === i * 2, 'connect and disconnect are reported')
                }
            }
            finally {
                n = await w.stop()
            }
            assert.equal(n, 0)
            assert.deepEqual(sink.msgs, Array(4).fill(`[${TAG}] onClientChange failed`))
            for (let info of sink.infos) {
                assert.equal(info.reason, 'onClientChange')
                if (errType !== undefined) {
                    assert.equal(info.errType, errType)
                }
                assert.equal(JSON.stringify(info).includes('SECRET'), false)
            }
        })
    }


    it('函數回傳undefined: 回覆不帶output亦不帶reject, 使用者端得undefined; 回傳null者照常帶null', async function() {
        let l = await lib({ funcs: { u: () => undefined, au: async () => {}, n: () => null } })
        let r = await openWs(l.port)
        defer(r.close)
        assert.deepEqual([(await r.ask({ func: 'u' })).raw, (await r.ask({ func: 'au' })).raw, (await r.ask({ func: 'n' })).raw], ['{"_id":"ask-1"}', '{"_id":"ask-2"}', '{"_id":"ask-3","output":null}'])
        let { pm } = await client(l.url)
        let wo = await pm
        assert.deepEqual([await wo.u(), await wo.au(), await wo.n()], [undefined, undefined, null])
    })


    it('取名單時伺服器端之回覆既無output亦無reject者, 仍為取得名單失敗', async function() {
        let fx = await startFixture((wsc) => {
            wsc.on('message', (m) => wsc.send(JSON.stringify({ _id: JSON.parse(m)._id })))
        })
        let { pm, c } = await client(fx.url)
        let settled = false
        pm.then(() => {
            settled = true
        }, () => {
            settled = true
        })
        await waitUntil(() => c.errors.length === 1, 'notified')
        assert.deepEqual([c.errors[0].code, c.errors[0].message, settled], ['W_COMOR_REMOTE_ERROR', 'unknown error', false])
    })


    //check, 錯誤之各屬性只有文字與數字而不含指定文字; 主機名稱有多個位址者為AggregateError, 其errors內各錯誤亦同
    function checkPlain(err, sec) {
        assert.equal(err instanceof Error, true)
        for (let k of Reflect.ownKeys(err)) {
            if (k === 'errors') {
                err.errors.forEach((e) => checkPlain(e, sec))
                continue
            }
            assert.ok(['string', 'number'].includes(typeof err[k]), `${String(k)} is a ${typeof err[k]}`)
            assert.equal(String(err[k]).includes(sec), false, String(k))
        }
    }


    for (let [name, getUrl] of [
        ['401', () => refuse(401)],
        ['500', () => refuse(500)],
        ['連線被拒', () => `ws://${HOST}:1`],
        ['以主機名稱連線而被拒', () => 'ws://localhost:1'],
    ]) {
        it(`連線失敗(${name}): 交給opt.error之錯誤不帶請求、連線或事件物件, 不含token與標頭`, async function() {
            let SEC = 'SECRETfake0123456789'
            let { c } = await client(await getUrl(), { token: SEC })
            await waitUntil(() => c.errors.length === 1, 'notified')
            checkPlain(c.errors[0], SEC)
        })
    }

})
