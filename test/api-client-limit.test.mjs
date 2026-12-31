//api層: 使用者端單則訊息之接收上限, 握手被拒之通知, 非ASCII之網址, 與錯誤所含之內容
//案名前綴對應規則帳本(sgud/rule/rulebook_client.md): 〈C10〉接收上限 〈C1〉連線設定 〈C11〉錯誤不含憑證
import assert from 'assert/strict'
import http from 'http'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import { HOST, WebSocket, serve, closeFixtures, settle, waitUntil } from './tools/comorWsTools.mjs'
import { lib, client, closeAll, defer, mkSink } from './tools/comorWsLib.mjs'
import { leaks } from './tools/leak.mjs'


let SEC = 'SECRETfake0123456789abcdefXYZ'


//refuse, 起一個對升級請求回status之HTTP伺服器, 回傳其網址
async function refuse(status) {
    let hs = http.createServer(() => {})
    hs.on('upgrade', (req, sock) => {
        sock.on('error', () => {})
        sock.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)
    })
    await new Promise((resolve) => hs.listen(0, HOST, resolve))
    defer(function() {
        hs.closeAllConnections()
        hs.close()
    })
    return `ws://${HOST}:${hs.address().port}`
}


//replyOfBytes, 組一則回覆使其位元組數恰為n
function replyOfBytes(msg, n) {
    let base = JSON.stringify({ _id: msg._id, output: '' })
    return JSON.stringify({ _id: msg._id, output: 'a'.repeat(n - base.length) })
}


describe('api-client-limit', function() {
    this.timeout(60000)

    afterEach(async function() {
        await closeAll()
        await closeFixtures()
    })


    describe('〈C10〉單則訊息之接收上限(opt.maxMessageBytes)', function() {

        it('傳給ws之上限: 未給為104857600, 給了1至2147483647之整數(含字串型)採用, 無效者取預設並於debug為true時警告', async function() {
            let l = await lib()

            //ws建立連線時所給之上限, 只記使用者端者
            let got = []
            let orig = WebSocket.prototype.setSocket
            WebSocket.prototype.setSocket = function(socket, head, o) {
                if (!this._isServer) {
                    got.push(o.maxPayload)
                }
                return orig.call(this, socket, head, o)
            }
            defer(function() {
                WebSocket.prototype.setSocket = orig
            })

            let bad = [2147483648, 4294967297, 0, -5, 1.5, 'abc', NaN, Infinity, {}, true, '']
            for (let [v, expected] of [[undefined, 104857600], [null, 104857600], [2048, 2048], ['4096', 4096], [2147483647, 2147483647], ...bad.map((b) => [b, 104857600])]) {
                getOptReader.resetWarned()
                let sink = mkSink()
                let { pm } = await client(l.url, { maxMessageBytes: v, debug: true, funLog: sink.fn })
                assert.equal((await settle(pm)).state, 'resolved')
                assert.deepEqual([got.pop(), got.length], [expected, 0], String(v))
                assert.deepEqual(sink.msgs, bad.includes(v) ? ['[w-comor-websocket WComorWebsocketClient] invalid opt.maxMessageBytes: must be an integer from 1 to 2147483647, using default 104857600'] : [], String(v))
                await pm.close()
            }

            //下限1: 任何回覆皆逾上限而取不到名單, 故只驗所給之上限與沒有無效值之警告
            getOptReader.resetWarned()
            let sink = mkSink()
            let { pm } = await client(l.url, { maxMessageBytes: 1, debug: true, funLog: sink.fn })
            await waitUntil(() => got.length > 0, 'connected')
            assert.equal(got[0], 1)
            assert.deepEqual(sink.msgs.filter((s) => s.includes('maxMessageBytes')), [])
            await pm.close()
        })

        it('恰為上限之回覆照常; 超過1位元組者該連線被關閉, 等待回覆中之呼叫皆失敗, opt.error與opt.close各一次, 其後重連而可呼叫', async function() {
            let limit = 1000
            let extra = 0
            let f = await serve({
                big: (wsc, msg) => wsc.send(replyOfBytes(msg, limit + extra)),
                hold: () => {},
            })
            let { pm, c } = await client(f.url, { maxMessageBytes: limit })
            let wo = (await settle(pm)).value
            assert.equal((await wo.big()).length > 900, true)

            extra = 1
            let held = settle(wo.hold())
            for (let st of [await settle(wo.big()), await held]) {
                assert.deepEqual([st.state, st.error?.code], ['rejected', 'W_COMOR_DISCONNECTED'])
            }
            await waitUntil(() => c.close === 1, 'closed')
            assert.deepEqual(c.errors.map((err) => err.message), ['Max payload size exceeded'])

            extra = 0
            await waitUntil(() => c.open === 2, 'reconnected')
            assert.equal((await wo.big()).length > 900, true)
            assert.deepEqual([c.open, c.close, c.reconn, c.errors.length], [2, 1, 1, 1])
        })

    })


    describe('〈C1〉網址', function() {

        it('路徑與查詢含非ASCII文字者: 所送出者與瀏覽器相同(以UTF-8百分比編碼)', async function() {
            let f = await serve({}, ['f'])
            for (let tail of ['/中文', '/é/𠮷', '/a?q=中文', '/a?q=é&r=%E4%B8%AD', '?q=中文', '/a|b\'c']) {
                let { pm } = await client(`${f.url}${tail}`, { token: '中' })
                assert.equal((await settle(pm)).state, 'resolved', tail)
                let u = new URL(`${f.url}${tail}`)
                let got = new URL(f.requests.pop(), f.url)
                assert.equal(got.pathname, u.pathname, tail)
                assert.equal(got.search, `${u.search}${u.search === '' ? '?' : '&'}token=%E4%B8%AD`, tail)
                await pm.close()
            }
        })

        it('權杖過長(握手之請求列與標頭合計逾16 KB)而被伺服器以431拒絕者: opt.error收到一次而可讀出狀態碼, opt.open 0次; 未逾者照常連線', async function() {
            let l = await lib({ funcs: { f: (v) => v } })
            let ok = await client(l.url, { token: 'k'.repeat(15000) })
            assert.equal((await settle(ok.pm)).state, 'resolved')

            let { c } = await client(l.url, { token: 'k'.repeat(17000) })
            await waitUntil(() => c.close === 1, 'closed')
            assert.deepEqual([c.open, c.errors.map((err) => err.message)], [0, ['Unexpected server response: 431']])
        })

    })


    describe('〈C11〉opt.error收到之錯誤不含token與網址所帶之憑證', function() {

        for (let [name, target, want] of [
            ['連線被拒', () => `ws://${HOST}:1`, 'ECONNREFUSED'],
            ['握手被拒(401)', () => refuse(401), 'Unexpected server response: 401'],
            ['握手被拒(503)', () => refuse(503), 'Unexpected server response: 503'],
        ]) {
            it(name, async function() {
                let { c } = await client(`${await target()}/?api_key=${SEC}`, { token: SEC })
                await waitUntil(() => c.errors.length > 0, 'opt.error')
                let err = c.errors[0]
                assert.equal(err instanceof Error, true)
                assert.equal(`${err.code} ${err.message}`.includes(want), true, err.message)
                assert.deepEqual(leaks(err, SEC), [])
            })
        }

        it('回覆逾上限而中斷, 與取得名單失敗', async function() {
            let f = await serve({ big: (wsc, msg) => wsc.send(replyOfBytes(msg, 2000)) })
            let a = await client(f.url, { token: SEC, maxMessageBytes: 1000 })
            let st = await settle((await settle(a.pm)).value.big())
            await waitUntil(() => a.c.errors.length > 0, 'opt.error')
            assert.deepEqual([leaks(st.error, SEC), leaks(a.c.errors, SEC)], [[], []])

            let l = await lib({ filterFuncs: () => null })
            let b = await client(l.url, { token: SEC })
            await waitUntil(() => b.c.errors.length > 0, 'opt.error')
            assert.equal(b.c.errors[0].code, 'W_COMOR_REMOTE_ERROR')
            assert.deepEqual(leaks(b.c.errors, SEC), [])
        })

    })

})
