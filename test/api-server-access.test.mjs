//api層: 本套件伺服器之驗證判定、檢查函數之時限、未設驗證之提示、監聽位址、非升級請求、診斷出口與回覆之形狀
//各案之伺服器建立於同一個子行程內(只綁127.0.0.1), 該子行程於全部案例後仍在執行且以離開碼0結束, 即為遠端輸入不使行程結束之證據
//案名前綴對應規則帳本(sgud/rule/rulebook_server.md): 〈W2〉函數結果與失敗之回覆 〈W3〉驗證 〈W4〉函數清單依token 〈W6〉監聽位址 〈W7〉port 〈W8〉opt讀取 〈W9〉接收上限 〈W10〉關閉 〈W11〉非升級請求 〈WR〉診斷出口
import assert from 'assert/strict'
import net from 'net'
import { startPool, startChild, openWs, openNet, tryOpenWs, frame, killAll, HOST, waitUntil } from './tools/comorWsTools.mjs'


//TAG, 診斷標籤之前綴
let TAG = 'w-comor-websocket WComorWebsocketServer'


//MASKED, 夾具拋出之錯誤訊息經遮蔽憑證後之文字(原文見comorWsChild.mjs之leakText)
function MASKED(what) {
    return `Error: SECRET-MARK-${what} ws://***@db.local/x`
}


//固定之失敗回覆
let NO_AUTH = { output: { err: 'can not authenticate token' }, reject: true }
let NO_FUNC = { output: { err: 'can not find function' }, reject: true }
let NO_FILTER = { output: { err: 'can not filter functions' }, reject: true }
let NO_SERIAL = { output: { err: 'can not serialize output' }, reject: true }


//logsOf, 執行fn期間該伺服器經funLog輸出之紀錄(前後各同步一次子行程之stdout)
async function logsOf(srv, fn) {
    await srv.sync()
    let n0 = srv.of('funLog').length
    await fn()
    await srv.sync()
    return srv.of('funLog').slice(n0)
}


//checkLogs, 紀錄恰為n筆且每筆之標籤、摘要與第3引數皆如預期, 第1、2引數不含錯誤訊息與token
function checkLogs(logs, n, { reason, label, errType, errCode, detail, token }) {
    assert.equal(logs.length, n, JSON.stringify(logs))
    for (let e of logs) {
        assert.equal(e.msg, `[${TAG}] ${label} failed`)
        assert.deepEqual(e.info, Object.assign({ fn: TAG, reason, errType }, errCode === undefined ? {} : { errCode }))
        assert.equal(e.n, 3)
        assert.equal(e.detail, detail)
        let safe = JSON.stringify([e.msg, e.info])
        assert.equal(safe.includes('SECRET-MARK'), false)
        if (token !== undefined) {
            assert.equal(safe.includes(token), false)
        }
    }
}


//httpRaw, 以net送出一則HTTP請求, bodyBytes大於0時持續送出本體直到送完或對方關閉; 回傳{ text(收到之回應), sent(已送出之本體位元組數) }
async function httpRaw(port, head, bodyBytes = 0) {
    let sock = net.connect(port, HOST)
    let chunks = []
    let closed = false
    sock.on('error', function() {})
    sock.on('data', function(d) {
        chunks.push(d)
    })
    sock.on('close', function() {
        closed = true
    })
    sock.write(head)
    let sent = 0
    let chunk = Buffer.alloc(65536, 0x61)
    while (sent < bodyBytes && !sock.destroyed) {
        sent += chunk.length
        await new Promise(function(resolve) {
            sock.write(chunk, resolve) //寫入完成或失敗(對方已關閉)皆呼叫
        })
    }
    await waitUntil(function() {
        return closed
    }, 'connection closed by the server')
    return { text: Buffer.concat(chunks).toString('latin1'), sent }
}


describe('api-server-access', function() {
    this.timeout(30000)

    let pool = null

    before(function() {
        pool = startPool({ timers: true })
    })

    after(async function() {
        try {
            //全部案例後: 行程仍在、以離開碼0結束; 給了funLog者主控台只有Server running at
            assert.ok(pool.alive(), `server process must still be running (stderr: ${pool.err.slice(0, 300)})`)
            assert.equal(pool.err, '')
            if (pool.of('ctor').some((e) => e.ok)) { //只跑不用此行程之案例時沒有輸出
                assert.ok(pool.of('out').length > 0)
            }
            for (let e of pool.of('out')) {
                assert.ok(e.line.startsWith('Server running at: ws://'), e.line)
            }
            assert.equal((await pool.quit()).code, 0)
        }
        finally {
            await killAll()
        }
    })


    describe('〈W3〉authenticate之判定: 等候後恰為true才通過', function() {
        let srv = null
        let c = null

        before(async function() {
            srv = await pool.boot({})
            c = await openWs(srv.port, 'u')
        })

        after(function() {
            c.close()
        })

        //三個入口(握手、一般呼叫、getFuncs)皆依同一判定
        async function threeWays(t) {
            let h = await tryOpenWs(srv.port, t)
            let calls = srv.of('call').length
            let r1 = (await c.ask({ token: t, func: 'pub', input: null })).rest
            let r2 = (await c.ask({ token: t, func: 'getFuncs' })).rest
            await srv.sync()
            return { h, r1, r2, ran: srv.of('call').length - calls }
        }
        function assertRefused(r) {
            assert.deepEqual(r, { h: { ok: false, statusCode: 401, message: 'unexpected response 401' }, r1: NO_AUTH, r2: NO_AUTH, ran: 0 })
        }

        let names = ['true', 'false', 'undef', 'null', 'zero', 'empty', 'one', 'strtrue', 'strfalse', 'obj', 'objerr', 'arr', 'boxtrue', 'throw']
        for (let name of names) {
            for (let mode of ['d', 'p']) {
                it(`${mode === 'd' ? '直接回傳' : '以Promise回傳'}${name}: ${name === 'true' ? '通過' : '握手401, 呼叫與getFuncs得固定訊息與reject, 函數未執行'}, 紀錄照其類別`, async function() {
                    let t = `a:${mode}:${name}`
                    let r = null
                    let logs = await logsOf(srv, async function() {
                        r = await threeWays(t)
                    })
                    if (name === 'true') {
                        assert.deepEqual(r.h, { ok: true })
                        assert.deepEqual(r.r1, { output: 'pub' })
                        assert.equal(r.r2.output.sys, 'sys')
                        assert.ok(r.r2.output.funcs.includes('pub'))
                        assert.equal(r.ran, 1)
                        assert.deepEqual(logs, [])
                        return
                    }
                    assertRefused(r)
                    if (name === 'false') {
                        assert.deepEqual(logs, [], '回false是正常之不通過, 不記')
                    }
                    else if (name === 'throw') {
                        checkLogs(logs, 3, { reason: 'authenticate', label: 'authenticate', errType: 'Error', detail: MASKED('authenticate'), token: t })
                    }
                    else {
                        checkLogs(logs, 3, { reason: 'authenticate', label: 'authenticate (result is not a boolean)', errType: 'Error', detail: 'Error: invalid authenticate result: must be true or false', token: t })
                    }
                })
            }
        }

        //特殊之拒絕值: 仍有回覆且各恰一筆紀錄
        let odd = [
            ['undef', 'authenticate', 'undefined', '__undefined__'],
            ['revoked', 'authenticate', 'Proxy', 'string: [Proxy]'],
            ['cancelled', 'authenticate', 'string', 'string: '],
        ]
        for (let [name, label, errType, detail] of odd) {
            it(`以${name}拒絕: 握手401, 呼叫與getFuncs得固定訊息, 各恰一筆紀錄`, async function() {
                let logs = await logsOf(srv, async function() {
                    assertRefused(await threeWays(`a:x:${name}`))
                })
                checkLogs(logs, 3, { reason: 'authenticate', label, errType, detail })
            })
        }
        it('拒絕值之code為拋錯之存取器, 或為TIMEOUT: 仍有回覆且各恰一筆紀錄, 後者只影響標籤', async function() {
            for (let [name, label] of [['codegetter', 'authenticate'], ['timeoutcode', 'authenticate (timeout)']]) {
                let logs = await logsOf(srv, async function() {
                    assertRefused(await threeWays(`a:x:${name}`))
                })
                assert.deepEqual(logs.map((e) => e.msg), Array(3).fill(`[${TAG}] ${label} failed`), name)
            }
        })
    })


    describe('〈W3〉檢查函數之時限(opt.checkTimeoutMs)', function() {

        it('永不落定之authenticate: 握手得401, 呼叫與getFuncs得固定訊息, 各一筆逾時之紀錄; 逾時後才reject者不使行程結束', async function() {
            let srv = await pool.boot({ opt: { checkTimeoutMs: 200 } })
            let c = await openWs(srv.port, 'u')
            for (let t of ['a:never', 'a:laterej:300']) {
                let logs = await logsOf(srv, async function() {
                    let t0 = Date.now()
                    let [h, r1, r2] = await Promise.all([tryOpenWs(srv.port, t), c.ask({ token: t, func: 'pub' }), c.ask({ token: t, func: 'getFuncs' })])
                    assert.equal(h.statusCode, 401)
                    assert.ok(Date.now() - t0 < 2000, 'settled by the limit')
                    assert.deepEqual([r1.rest, r2.rest], [NO_AUTH, NO_AUTH])
                })
                checkLogs(logs, 3, { reason: 'authenticate', label: 'authenticate (timeout)', errType: 'Error', errCode: 'TIMEOUT', detail: 'Error: timeout[200ms]' })
            }
            await waitUntil(function() {
                return srv.of('late').length === 3
            }, 'late rejections')
            await srv.sync()
            assert.ok(srv.alive())
            assert.equal(srv.of('call').length, 0)
            c.close()
        })

        it('時限內才落定者照常: 100毫秒後resolve為true者通過, 0筆紀錄', async function() {
            let srv = await pool.boot({ opt: { checkTimeoutMs: 1000 } })
            let c = await openWs(srv.port, 'a:late:100:true')
            assert.deepEqual((await c.ask({ token: 'a:late:100:true', func: 'pub' })).rest, { output: 'pub' })
            assert.deepEqual((await c.ask({ token: 'f:late:100:all', func: 'pub' })).rest, { output: 'pub' })
            await srv.sync()
            assert.deepEqual(srv.of('funLog'), [])
            c.close()
        })

        //以夾具記錄之時限計時器毫秒數驗採用值: 依序為握手之authenticate、訊息之authenticate、filterFuncs
        let values = [
            ['未給', { $ref: 'undefined' }, 10000], ['null', null, 10000], ['1', 1, 1], ['字串500', '500', 500], ['2147483647', 2147483647, 2147483647],
            ['0', 0, 10000], ['-1', -1, 10000], ['1.5', 1.5, 10000], ['2147483648', 2147483648, 10000], ['字串x', 'x', 10000], ['Infinity', { $ref: 'Infinity' }, 10000], ['物件', {}, 10000],
        ]
        for (let [name, v, expected] of values) {
            it(`checkTimeoutMs為${name}: 採用${expected}, authenticate與filterFuncs各別計時`, async function() {
                let srv = await pool.boot({ opt: { checkTimeoutMs: v } })
                let n0 = pool.of('timer').length
                let c = await openWs(srv.port, 'u')
                await c.ask({ token: 'u', func: 'getFuncs' })
                await srv.sync()
                assert.deepEqual(pool.of('timer').slice(n0).map((e) => e.ms), [expected, expected, expected])
                c.close()
            })
        }

        it('checkTimeoutMs無效且debug為true: 以固定詞彙警告', async function() {
            let srv = await pool.boot({ opt: { checkTimeoutMs: 0, debug: true } })
            assert.deepEqual(srv.of('funLog').map((e) => e.msg), [`[${TAG}] invalid opt.checkTimeoutMs: must be an integer from 1 to 2147483647, using default 10000`])
        })
    })


    describe('〈W3〉未設驗證之提示', function() {
        let NOTICE = {
            ev: 'funLog',
            msg: `[${TAG}] no verification is set, anyone who can connect can use this service; set opt.authenticate to require it`,
            info: { fn: TAG, reason: 'noAuthenticate' },
            n: 2,
            detail: '__undefined__',
        }
        function notices(srv) {
            return srv.of('funLog').filter(function(e) {
                return e.info.reason === 'noAuthenticate'
            })
        }
        function strip(e) {
            let o = Object.assign({}, e)
            delete o.id
            return o
        }

        let none = [['未給', { auth: false }], ['null', { opt: { authenticate: null } }], ['鍵名拼錯', { auth: false, opt: { authentication: { $ref: 'fn' } } }]]
        for (let [name, cfg] of none) {
            it(`authenticate${name}: 照舊放行, 於開始監聽前提示恰一次`, async function() {
                let srv = await pool.boot(cfg)
                let c = await openWs(srv.port, 'anyone')
                assert.deepEqual((await c.ask({ token: 'other', func: 'pub' })).rest, { output: 'pub' })
                await srv.sync()
                assert.deepEqual(srv.of('funLog').map(strip), [NOTICE])
                let evs = srv.events.map((e) => e.ev)
                assert.ok(evs.indexOf('funLog') < evs.indexOf('listen'), 'before listening')
                c.close()
            })
        }

        it('給了authenticate者0次; opt無效而reject者0次', async function() {
            let srv = await pool.boot({})
            assert.equal(notices(srv).length, 0)
            for (let opt of [{ port: 'x' }, { host: 5 }, { filterFuncs: 5 }, { funcs: { $ref: 'getter' } }]) {
                let s = await pool.tryBoot({ auth: false, opt })
                await s.sync()
                assert.equal(s.of('ctor')[0].ok, false)
                assert.deepEqual(s.of('funLog'), [], JSON.stringify(opt))
            }
        })

        it('debug為true: 未宣告之鍵另有警告, 全部已宣告之鍵皆無', async function() {
            let srv = await pool.boot({ auth: false, opt: { authentication: { $ref: 'fn' }, debug: true } })
            assert.deepEqual(srv.of('funLog').map((e) => [e.msg, e.info]), [
                [`[${TAG}] invalid opt.authentication: unknown option, ignored`, { fn: TAG, reason: 'unknown', key: 'authentication' }],
                [NOTICE.msg, NOTICE.info],
            ])
            let all = await pool.boot({ opt: { port: 0, host: HOST, maxMessageBytes: 4096, checkTimeoutMs: 3000, logDetail: true, debug: true } })
            assert.deepEqual(all.of('funLog'), [])
        })
    })


    describe('〈W6〉〈W7〉監聽位址與埠', function() {

        for (let v of [0, '0']) {
            it(`port為${JSON.stringify(v)}而host為127.0.0.1: 由系統配埠, 回傳與輸出皆為實際之埠, 只綁該位址, opt.port不改`, async function() {
                let srv = await pool.boot({ opt: { port: v, host: HOST } }, { real: true })
                let ctor = await srv.ctor()
                let lis = srv.of('listening')[0]
                assert.ok(lis.port > 0)
                assert.equal(lis.address, HOST)
                assert.equal(ctor.port, lis.port)
                assert.deepEqual(ctor.keys, ['close', 'port'])
                assert.equal(ctor.pm, true)
                assert.equal(ctor.optPort, v)
                assert.ok(pool.of('out').some((e) => e.line === `Server running at: ws://${HOST}:${lis.port}`))
                let c = await openWs(lis.port, 'u')
                assert.deepEqual((await c.ask({ token: 'u', func: 'pub' })).rest, { output: 'pub' })
                let cl = await srv.waitEvent((e) => e.ev === 'clients', 'clients')
                assert.equal(cl.sameOpt, true, 'onClientChange之第2引數為呼叫端之opt')
                assert.equal(cl.optPort, v)
                c.close()
            })
        }

        //以夾具攔截listen: 引數為[埠, 位址, 引數個數], show為輸出之主機
        let args = [
            ['port與host皆未給', {}, [8080, '__undefined__', 1], 'localhost'],
            ['port與host皆為null', { port: null, host: null }, [8080, '__undefined__', 1], 'localhost'],
            ['port為1', { port: 1 }, [1, '__undefined__', 1], 'localhost'],
            ['port為65535', { port: 65535 }, [65535, '__undefined__', 1], 'localhost'],
            ['host為主機名稱', { port: 9001, host: 'my-host' }, [9001, 'my-host', 2], 'my-host'],
            ['host為IPv6位址', { port: 9002, host: '::1' }, [9002, '::1', 2], '[::1]'],
        ]
        for (let [name, opt, expected, show] of args) {
            it(`${name}: listen之引數為${JSON.stringify(expected.slice(0, 2))}, 輸出之主機為${show}`, async function() {
                let srv = await pool.boot({ opt })
                assert.deepEqual(srv.of('listen').map((e) => [e.port, e.host, e.n]), [expected])
                await srv.sync()
                assert.ok(pool.of('out').some((e) => e.line === `Server running at: ws://${show}:${srv.port}`))
            })
        }

        let bad = [
            ...[65536, -1, 1.5, '', 'x', false].map((v) => [{ port: v }, 'invalid opt.port: must be an integer from 0 to 65535']),
            ...['', 5, {}, [], false].map((v) => [{ host: v }, 'invalid opt.host: must be a non-empty string']),
            [{ port: 'x', host: 5 }, 'invalid opt.port: must be an integer from 0 to 65535'],
        ]
        for (let [opt, message] of bad) {
            it(`${JSON.stringify(opt)}: 以固定訊息reject(不同步拋錯), 不建立伺服器`, async function() {
                let srv = await pool.tryBoot({ opt })
                await srv.sync()
                let e = srv.of('ctor')[0]
                assert.deepEqual([e.ok, e.pm, e.message, e.code], [false, true, message, '__undefined__'])
                assert.deepEqual(srv.of('listen'), [])
                assert.deepEqual(srv.of('funLog'), [])
            })
        }

        it('host為本機沒有之位址: 以原錯誤reject(帶code), 不交funLog', async function() {
            let srv = await pool.tryBoot({ opt: { port: 0, host: '192.0.2.1' } }, { real: true })
            await srv.sync()
            let e = srv.of('ctor')[0]
            assert.deepEqual([e.ok, e.pm, e.code], [false, true, 'EADDRNOTAVAIL'])
            assert.deepEqual(srv.of('listening'), [])
            assert.deepEqual(srv.of('funLog'), [])
        })
    })


    describe('〈W10〉關閉', function() {

        it('關閉後: 埠可立即再用, 連線以1001關閉而onClientChange至0, 重複呼叫回同一個Promise', async function() {
            let srv = await pool.boot({})
            let cs = [await openWs(srv.port, 'u'), await openWs(srv.port, 'u')]
            let e = await srv.closeServer()
            assert.deepEqual([e.same, e.again, e.value], [true, true, '__undefined__'])
            assert.ok(e.ms < 1500, `no need to wait for the limit (${e.ms}ms)`)
            for (let c of cs) {
                await c.waitClosed()
                assert.equal(c.closeCode(), 1001)
            }
            await srv.sync()
            assert.deepEqual(srv.of('clients').map((x) => x.n), [1, 2, 1, 0])
            await assert.rejects(openWs(srv.port, 'u'), { code: 'ECONNREFUSED' })
            let again = await pool.boot({ opt: { port: srv.port, host: HOST } }, { real: true })
            assert.equal(again.port, srv.port)
            let c = await openWs(again.port, 'u')
            assert.deepEqual((await c.ask({ token: 'u', func: 'pub' })).rest, { output: 'pub' })
            c.close()
        })

        //以子行程之事件次序為準: closed事件於close()所回傳者resolve之當下送出
        let peers = [
            ['一般連線', { openPeers: (port) => Promise.all([openWs(port, 'u'), openWs(port, 'u')]) }],
            ['對端不回關閉框', { openPeers: (port) => Promise.all([openNet(port), openNet(port)]) }],
        ]
        for (let [name, { openPeers }] of peers) {
            it(`close()完成之當下onClientChange皆已呼叫, 末次為0(${name})`, async function() {
                let srv = await pool.boot({})
                await openPeers(srv.port)
                await srv.closeServer()
                await srv.sync()
                assert.deepEqual(srv.events.filter((e) => ['clients', 'closed'].includes(e.ev)).map((e) => (e.ev === 'closed' ? 'closed' : e.n)), [1, 2, 1, 0, 'closed'])
            })
        }

        it('等待各連線關閉之時限恰為2000毫秒, 只起一個計時器', async function() {
            let srv = await pool.boot({})
            let n0 = pool.of('closeTimer').length
            await srv.closeServer() //夾具於此期間重複呼叫close()
            await srv.sync()
            assert.deepEqual(pool.of('closeTimer').slice(n0).map((e) => e.ms), [2000])
        })

        it('開始關閉後才收到之訊息不處理: 不呼叫authenticate, 不執行函數', async function() {
            let srv = await pool.boot({})
            let raw = await openNet(srv.port)
            raw.send(frame({ payload: JSON.stringify({ token: 'before', _id: 'b', func: 'pub' }) }))
            await srv.waitEvent((e) => e.ev === 'call', 'the message before closing is handled')
            let p = srv.closeServer()
            await waitUntil(function() {
                return raw.data().includes(Buffer.from([0x88, 0x02, 0x03, 0xe9])) //伺服器送來之關閉框(1001)
            }, 'close frame')
            raw.send(frame({ payload: JSON.stringify({ token: 'after', _id: 'a', func: 'pub' }) }))
            await p
            assert.deepEqual(srv.of('auth').map((e) => e.token), ['u', 'before'])
            assert.equal(srv.of('call').length, 1)
        })

        for (let [name, token, ev, n] of [['authenticate', 'a:late:1000:true', 'auth', 2], ['filterFuncs', 'f:late:1000:all', 'filter', 1]]) { //握手亦呼叫authenticate一次, 故為2
            it(`開始關閉時已在等候${name}之請求: 通過後仍執行函數, 結果不送出`, async function() {
                let srv = await pool.boot({})
                let c = await openWs(srv.port, 'u')
                c.send({ token, _id: 'w', func: 'pub' })
                await waitUntil(() => srv.of(ev).length === n, 'the request under check')
                await srv.closeServer()
                await c.waitClosed()
                assert.deepEqual([srv.of('late').length, srv.of('call').length], [0, 0], 'closed before checked')
                await srv.waitEvent((e) => e.ev === 'call', 'the function runs after closing')
                await srv.sync()
                assert.equal(srv.of('late').length, 1)
                assert.equal(srv.of('call').length, 1)
                assert.deepEqual(c.msgs, [])
            })
        }

        it('有尚在驗證之握手時close()不等其落定: 遠早於檢查時限即完成, 該握手之連線被結束', async function() {
            let srv = await pool.boot({ opt: { checkTimeoutMs: 3000 } }) //時限須大於下列門檻, 否則等到逾時才完成者亦在門檻內
            let p = tryOpenWs(srv.port, 'a:never')
            await waitUntil(() => srv.of('auth').length === 1, 'the handshake under verification')
            let e = await srv.closeServer()
            assert.ok(e.ms < 1500, `close took ${e.ms}ms`)
            assert.equal((await p).ok, false)
        })

        //各種狀態下呼叫close(): 皆於4秒內完成, 其後連線得ECONNREFUSED, 行程可自行結束(離開碼0, 無殘留計時器)
        //setup回傳{ check, closeOpt }; closeOpt為close指令另帶之設定; wait為完成close()之時間範圍(毫秒), exit為close()完成後至行程結束之時間上限(毫秒), checkTimeoutMs為檢查時限(未給為500)
        let states = [
            ['無連線', { wait: [0, 1500], exit: 1500 }, async function() {
                return {}
            }],
            ['有一般連線', { wait: [0, 1500], exit: 1500 }, async function(srv) {
                let c = await openWs(srv.port, 'u')
                return { check: () => c.waitClosed() }
            }],
            ...[['有閒置之TCP連線', ''], ['有請求未送完之TCP連線', 'GET / HTTP/1.1\r\nHost: x\r\n']].map(([name, head]) => [name, { wait: [0, 1500], exit: 1500 }, async function(srv) {
                let sock = net.connect(srv.port, HOST)
                let closed = false
                sock.on('error', function() {})
                sock.on('close', function() {
                    closed = true
                })
                await new Promise(function(resolve) {
                    sock.once('connect', resolve)
                })
                if (head !== '') {
                    sock.write(head)
                    await openWs(srv.port, 'u').then((c) => c.rpc('pub')) //其後之連線已得到回覆, 即先送出之部分請求亦已到達
                }
                return { check: () => waitUntil(() => closed, 'tcp connection closed') }
            }]),
            ['對端不回關閉框', { wait: [1900, 4000], exit: 1500 }, async function(srv) {
                let raw = await openNet(srv.port)
                return { check: () => raw.waitClose() }
            }],
            ['有執行中之函數', { wait: [0, 1500], exit: 2500 }, async function(srv) {
                let c = await openWs(srv.port, 'u')
                c.send({ token: 'u', _id: 's', func: 'slowMark', input: { ms: 700 } })
                await srv.waitEvent((e) => e.ev === 'call', 'function started')
                return {
                    check: async function() {
                        await c.waitClosed()
                        assert.equal(srv.of('done').length, 1, 'the running function is not interrupted')
                        assert.deepEqual(c.msgs, [], 'its result is not sent')
                    }
                }
            }],
            ['有尚在驗證之握手(永不落定者與關閉後才落定者)', { wait: [0, 1500], exit: 2000 }, async function(srv) {
                let ps = ['a:never', 'a:late:300:true'].map((t) => tryOpenWs(srv.port, t))
                await waitUntil(function() {
                    return srv.of('auth').length === 2
                }, 'both handshakes under verification')
                return {
                    check: async function() {
                        for (let r of await Promise.all(ps)) {
                            assert.equal(r.ok, false)
                        }
                        assert.equal(srv.of('late').length, 1, 'verified after closing')
                        assert.deepEqual(srv.of('clients'), [])
                    }
                }
            }],

            //authenticate回false後隔40次微任務即關閉: 401已開始送出而尚未送完, 其連線不屬尚在驗證者, 亦不在http伺服器closeAllConnections之範圍
            //檢查時限須大於自扣住至放行之時間, 否則逾時即先被拒而連線已結束
            ['有剛被拒之握手(401尚未送完)', { wait: [0, 1500], exit: 1500, checkTimeoutMs: 10000 }, async function(srv) {
                let p = tryOpenWs(srv.port, 'a:hold:false')
                await waitUntil(() => srv.of('auth').length === 1, 'the handshake under verification')
                return {
                    closeOpt: { ticks: 40 },
                    check: async function() {
                        assert.deepEqual(srv.of('closing').map((e) => e.n), [1], 'its connection is still there when close() is called')
                        assert.equal((await p).statusCode, 401, 'refused before closing') //關閉時尚在驗證者其連線直接被結束, 收不到回應
                    }
                }
            }],
        ]
        for (let [name, lim, setup] of states) {
            it(`${name}時呼叫close(): 如期完成, 其後連線得ECONNREFUSED, 行程自行以離開碼0結束`, async function() {
                let srv = await startChild({ extra: 'probe', opt: { port: 0, host: HOST, checkTimeoutMs: lim.checkTimeoutMs || 500 } }, { real: true })
                await srv.ready()
                let { check, closeOpt } = await setup(srv)
                let e = await srv.closeServer(Object.assign({ release: true }, closeOpt))
                let t0 = Date.now()
                assert.ok(e.ms >= lim.wait[0] && e.ms < lim.wait[1], `close took ${e.ms}ms`)
                assert.equal(e.same, true)
                assert.deepEqual(srv.events.filter((v) => ['serverClose', 'closed'].includes(v.ev)).map((v) => v.ev), ['serverClose', 'closed'], 'every tcp connection is ended before close() resolves')
                await assert.rejects(openWs(srv.port, 'u'), { code: 'ECONNREFUSED' })
                let r = await srv.exited
                assert.equal(r.code, 0, srv.err)
                assert.ok(r.at - t0 < lim.exit, `exited ${r.at - t0}ms after closing`)
                if (check) {
                    await check()
                }
                assert.equal(srv.err, '')
            })
        }
    })


    describe('〈W9〉接收上限', function() {
        let values = [
            ['未給', { $ref: 'undefined' }, 104857600], [1, 1, 1], ['字串4096', '4096', 4096], [2147483647, 2147483647, 2147483647],
            ...[2147483648, 3000000000, 4294967296, 4294967297, 0, -1, -5, 1.5, 'abc'].map((v) => [JSON.stringify(v), v, 104857600]),
        ]
        for (let [name, v, expected] of values) {
            it(`maxMessageBytes為${name}: 傳給ws者為${expected}${v === 4294967297 ? ', 一般訊息照常得到回覆' : ''}`, async function() {
                let srv = await pool.boot({ opt: { maxMessageBytes: v } })
                let c = await openWs(srv.port, 'u')
                if (v === 4294967297) {
                    assert.deepEqual((await c.ask({ token: 'u', func: 'pub' })).rest, { output: 'pub' })
                }
                await srv.sync()
                assert.deepEqual(srv.of('upgrade').map((e) => e.maxPayload), [expected])
                c.close()
            })
        }
    })


    describe('〈W11〉非升級之HTTP請求與升級請求之路徑', function() {
        let srv = null

        before(async function() {
            srv = await pool.boot({})
        })

        it('GET: 回426與固定內文, 其後關閉該連線', async function() {
            let { text } = await httpRaw(srv.port, 'GET / HTTP/1.1\r\nHost: x\r\n\r\n')
            let [head, body] = text.split('\r\n\r\n')
            let lines = head.split('\r\n')
            assert.equal(lines[0], 'HTTP/1.1 426 Upgrade Required')
            for (let h of ['Content-Type: text/plain', 'Content-Length: 16', 'Connection: close']) {
                assert.ok(lines.includes(h), `${h} in ${head}`)
            }
            assert.equal(body, 'Upgrade Required')
        })

        it('POST宣告大本體: 於送出5 MB之前即被關閉, 不收其本體', async function() {
            let { sent } = await httpRaw(srv.port, 'POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 20971520\r\n\r\n', 5 * 1024 * 1024)
            assert.ok(sent < 5 * 1024 * 1024, `sent ${sent}`)
        })

        for (let p of ['/', '/getFuncs', '/any/path?token=u']) {
            it(`${p}之GET、POST、OPTIONS: 皆得426, 不呼叫authenticate, 不執行函數`, async function() {
                let s = await pool.boot({})
                for (let m of ['GET', 'POST', 'OPTIONS']) {
                    let { text } = await httpRaw(s.port, `${m} ${p} HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n`)
                    assert.ok(text.startsWith('HTTP/1.1 426 '), `${m} ${text.slice(0, 40)}`)
                }
                await s.sync()
                assert.deepEqual([s.of('auth').length, s.of('filter').length, s.of('call').length], [0, 0, 0])
            })
        }

        it('CONNECT: 沒有回覆而直接關閉該連線, 不呼叫authenticate, 不執行函數, 其後之連線照常', async function() {
            let s = await pool.boot({})
            for (let target of ['x:1', '/']) {
                let { text } = await httpRaw(s.port, `CONNECT ${target} HTTP/1.1\r\nHost: x\r\n\r\n`)
                assert.equal(text, '', target)
            }
            await s.sync()
            assert.deepEqual([s.of('auth').length, s.of('filter').length, s.of('call').length], [0, 0, 0])
            let c = await openWs(s.port, 'u')
            assert.deepEqual((await c.ask({ token: 'u', func: 'pub' })).rest, { output: 'pub' })
            c.close()
        })

        it('任何路徑之升級請求皆經同一驗證: token無效者得401', async function() {
            for (let q of ['?token=denied', 'any/path?token=denied']) {
                let raw = await openNet(srv.port, q)
                assert.equal(raw.status, 401, q)
                raw.close()
            }
        })
    })


    describe('〈W4〉取得函數名單失敗: 使用端只收到固定訊息, 原因只交診斷出口', function() {
        let srv = null
        let c = null

        before(async function() {
            srv = await pool.boot({ opt: { checkTimeoutMs: 200 } })
            c = await openWs(srv.port, 'u')
        })

        after(function() {
            c.close()
        })

        let notArr = { label: 'filterFuncs (result is not an array)', errType: 'Error', detail: 'Error: invalid filterFuncs result: must be an array' }
        let failed = { label: 'filterFuncs', errType: 'Error', detail: MASKED('filterFuncs') }
        let rows = [
            ['d:throw', failed], ['p:throw', failed], ['d:hostile', failed],
            ['never', { label: 'filterFuncs (timeout)', errType: 'Error', errCode: 'TIMEOUT', detail: 'Error: timeout[200ms]' }],
            ...['undef', 'null', 'str', 'arrlike', 'num', 'obj'].flatMap((n) => [[`d:${n}`, notArr], [`p:${n}`, notArr]]),
            ['x:undef', { label: 'filterFuncs', errType: 'undefined', detail: '__undefined__' }],
            ['x:revoked', { label: 'filterFuncs', errType: 'Proxy', detail: 'string: [Proxy]' }],
            ['x:cancelled', { label: 'filterFuncs', errType: 'string', detail: 'string: ' }],
        ]
        for (let [name, exp] of rows) {
            it(`filterFuncs之結果為${name}: 呼叫存在與不存在之函數、getFuncs皆得can not filter functions與reject, 函數未執行, 各恰一筆紀錄`, async function() {
                let t = `f:${name}`
                let calls = srv.of('call').length
                let logs = await logsOf(srv, async function() {
                    for (let r of await Promise.all(['pub', 'nope', 'getFuncs'].map((func) => c.ask({ token: t, func })))) {
                        assert.deepEqual(r.rest, NO_FILTER)
                        assert.equal(r.raw.includes('SECRET-MARK'), false)
                    }
                })
                assert.equal(srv.of('call').length, calls)
                checkLogs(logs, 3, Object.assign({ reason: 'filterFuncs', token: t }, exp))
            })
        }

        it('filterFuncs直接回傳或以Promise回傳陣列: 照常使用, 0筆紀錄', async function() {
            let logs = await logsOf(srv, async function() {
                for (let t of ['f:d:all', 'f:p:all']) {
                    assert.deepEqual((await c.ask({ token: t, func: 'pub' })).rest, { output: 'pub' })
                }
            })
            assert.deepEqual(logs, [])
        })
    })


    describe('〈WR〉診斷出口', function() {

        //sources, 各種執行期失敗: [reason, 標籤, 引發者]; 除onClientChange外皆於同一伺服器引發
        async function trigger(srv) {
            let c = await openWs(srv.port, 'u')
            await c.ask({ token: 'a:d:throw', func: 'pub' })
            await c.ask({ token: 'f:d:throw', func: 'pub' })
            for (let func of ['breakSendCb', 'breakSend', 'breakReady']) {
                c.send({ token: 'u', _id: 'x', func })
                await c.ask({ token: 'u', func: 'pub' }) //前一則處理完畢後才送下一則
            }
            srv.emitError()
            await srv.sync()
            c.close()
            await waitUntil(function() {
                return srv.of('clients').length === 2
            }, 'connection closed')
            await srv.sync()
        }
        let expected = [
            ['onClientChange', 'onClientChange', 'onClientChange'],
            ['authenticate', 'authenticate', 'authenticate'],
            ['filterFuncs', 'filterFuncs', 'filterFuncs'],
            ['send', 'send output', 'send callback'],
            ['send', 'send output', 'send sync'],
            ['execFunction', 'execFunction', 'execFunction'],
            ['server', 'server error', 'server'],
            ['onClientChange', 'onClientChange', 'onClientChange'],
        ]

        for (let mode of ['throw', 'reject']) {
            it(`給了funLog(onClientChange${mode}): 每項失敗恰一筆(標籤、類別、遮憑證後之錯誤), 不影響其後之呼叫`, async function() {
                let srv = await pool.boot({ extra: 'probe', onClientChange: mode })
                await trigger(srv)
                assert.deepEqual(srv.of('funLog').map((e) => [e.msg, e.info, e.detail, e.n]), expected.map(([reason, label, what]) => {
                    return [`[${TAG}] ${label} failed`, { fn: TAG, reason, errType: 'Error' }, MASKED(what), 3]
                }))
            })

            it(`funLog自身${mode === 'throw' ? '拋錯' : '回傳rejection'}: 不外溢, 行程與其後之呼叫不受影響`, async function() {
                let srv = await pool.boot({ extra: 'probe', onClientChange: mode, funLog: mode })
                await trigger(srv)
                assert.equal(srv.of('funLog').length, expected.length)
                assert.ok(srv.alive())
            })
        }

        //未給funLog或非函數者: 改用console.warn; logDetail恰為true時第2引數改為遮憑證後之錯誤
        let exits = [
            ['未給funLog', {}, false],
            ['funLog非函數', { funLog: 5 }, false],
            ['logDetail為true', { logDetail: true }, true],
            ['logDetail為1', { logDetail: 1 }, false],
            ['logDetail為字串true', { logDetail: 'true' }, false],
        ]
        it('未給funLog或非函數: 以console.warn輸出標籤與類別; logDetail恰為true才改輸出遮憑證後之錯誤', async function() {
            await Promise.all(exits.map(async function([name, opt, detail]) {
                let srv = await startChild({ extra: 'probe', onClientChange: 'throw', funLog: false, auth: name !== 'logDetail為true', opt })
                await srv.ready()
                await trigger(srv).catch(function(err) {
                    throw new Error(`${name}: ${err.message}`)
                })
                await srv.quit()
                let text = srv.err.replace(/\s+/g, ' ')
                let count = (t) => text.split(t).length - 1
                for (let [reason, label, what] of expected) {
                    if (name === 'logDetail為true' && reason === 'authenticate') {
                        continue //該格未給authenticate, 以驗提示之第2引數
                    }
                    let n = expected.filter((r) => r[1] === label).length
                    if (detail) {
                        assert.equal(count(`[${TAG}] ${label} failed Error: SECRET-MARK-`), n, `${name} ${label}: ${text.slice(0, 600)}`)
                        assert.ok(text.includes(MASKED(what)), `${name} ${what}`)
                    }
                    else {
                        assert.equal(count(`[${TAG}] ${label} failed { fn: '${TAG}', reason: '${reason}', errType: 'Error' }`), n, `${name} ${label}: ${text.slice(0, 600)}`)
                    }
                }
                assert.equal(text.includes('SECRET-MARK'), detail, name)
                assert.equal(text.includes('Sup3rSecret'), false, name)
                if (detail) {
                    assert.ok(text.includes(`set opt.authenticate to require it { fn: '${TAG}', reason: 'noAuthenticate' }`))
                }
            }))
        })
    })


    describe('〈W2〉回覆只含_id、output與reject', function() {
        let srv = null
        let c = null

        before(async function() {
            srv = await pool.boot({ extra: 'probe' })
            c = await openWs(srv.port, 'u')
        })

        after(function() {
            c.close()
        })

        let rows = [
            ['成功', 'pub', 'SECRET-TOKEN', { output: 'pub' }],
            ['函數回傳undefined', 'undef', 'SECRET-TOKEN', {}],
            ['函數回傳含err鍵之物件', 'retErr', 'SECRET-TOKEN', { output: { err: 'x' } }],
            ['函數拒絕', 'boom', 'SECRET-TOKEN', { output: { err: 'func failed', name: 'Error' }, reject: true }],
            ['無法傳輸', 'big', 'SECRET-TOKEN', NO_SERIAL],
            ['找不到函數', 'SECRET-FUNC', 'SECRET-TOKEN', NO_FUNC],
            ['驗證不通過', 'pub', 'deny:SECRET-TOKEN', NO_AUTH],
            ['取得名單失敗', 'pub', 'f:d:str:SECRET-TOKEN', NO_FILTER],
        ]
        let extra = { input: 'SECRET-INPUT', clientId: 'SECRET-CID', other: 'SECRET-OTHER' }
        for (let [name, func, token, expected] of rows) {
            it(`${name}: 有無_id之回覆皆恰為${JSON.stringify(expected)}, 原文不含請求之其他欄位`, async function() {
                let { rest, raw } = await c.ask(Object.assign({ token, func }, extra))
                assert.deepEqual(rest, expected)
                let c2 = await openWs(srv.port, 'u')
                c2.send(Object.assign({ token, func }, extra))
                await waitUntil(() => c2.raws.length === 1, 'reply without _id')
                assert.deepEqual(c2.msgs, [expected])
                c2.close()
                for (let text of [raw, c2.raws[0]]) {
                    assert.equal(text.includes('SECRET'), false, text)
                    assert.equal(/"(token|func|input|clientId|other)"/.test(text), false, text)
                }
            })
        }

        it('getFuncs: 有無_id之回覆皆只含output, 名單為全部函數', async function() {
            let { rest, raw } = await c.ask(Object.assign({ token: 'SECRET-TOKEN', func: 'getFuncs' }, extra))
            assert.deepEqual(Object.keys(rest), ['output'])
            assert.deepEqual(Object.keys(rest.output), ['sys', 'funcs'])
            assert.equal(raw.includes('SECRET'), false)
            let c2 = await openWs(srv.port, 'u')
            c2.send({ token: 'u', func: 'getFuncs' })
            await waitUntil(() => c2.raws.length === 1, 'reply without _id')
            assert.deepEqual(c2.msgs, [rest])
            c2.close()
        })

        //驗證不通過與找不到函數 × 請求自帶之reject
        let refused = [
            ['驗證不通過', { token: 'denied', func: 'adm' }, NO_AUTH],
            ['不存在之名稱', { token: 'u', func: 'nope' }, NO_FUNC],
            ['func非字串', { token: 'u', func: ['adm'] }, NO_FUNC],
            ['缺少func', { token: 'u' }, NO_FUNC],
            ['該token不可用', { token: 'guest', func: 'adm' }, NO_FUNC],
        ]
        for (let [name, req, expected] of refused) {
            it(`${name}: 請求自帶之reject為無、true、false皆得同一回覆(reject恰為true), 函數未執行`, async function() {
                let calls = srv.of('call').length
                for (let own of [{}, { reject: true }, { reject: false }]) {
                    assert.deepEqual((await c.ask(Object.assign({}, req, own))).rest, expected)
                }
                await srv.sync()
                assert.equal(srv.of('call').length, calls)
            })
        }
    })


    describe('〈W8〉opt.funcs之形狀', function() {
        let rows = [
            ['無原型之物件', { $ref: 'nullproto' }, ['pub']],
            ['模組命名空間', { $ref: 'namespace' }, ['pub']],
            ['類別實例', { $ref: 'instancefn' }, []],
            ['Object.create(父物件)', { $ref: 'create' }, []],
            ['Map', { $ref: 'map' }, []],
            ['函數', { $ref: 'fn' }, []],
            ['陣列', [1], []],
            ['字串', 'abc', []],
            ['數字', 5, []],
            ['null', null, []],
        ]
        for (let [name, v, expected] of rows) {
            it(`funcs為${name}: 可用之函數為${JSON.stringify(expected)}`, async function() {
                let srv = await pool.boot({ opt: { funcs: v } })
                let c = await openWs(srv.port, 'u')
                assert.deepEqual((await c.ask({ token: 'u', func: 'getFuncs' })).rest, { output: { sys: 'sys', funcs: expected } })
                assert.deepEqual((await c.ask({ token: 'u', func: 'pub' })).rest, expected.length > 0 ? { output: 'pub' } : NO_FUNC)
                c.close()
            })
        }

        for (let [name, ref] of [['之成員存取器拋錯', 'getter'], ['為已撤銷之Proxy', 'revoked']]) {
            it(`funcs${name}: 以固定訊息reject, 不含所拋出之訊息, 不建立伺服器`, async function() {
                let srv = await pool.tryBoot({ opt: { funcs: { $ref: ref } } })
                await srv.sync()
                let e = srv.of('ctor')[0]
                assert.deepEqual([e.ok, e.pm, e.message], [false, true, 'invalid opt.funcs: must be a readable object'])
                assert.deepEqual(srv.of('listen'), [])
            })
        }
    })


    describe('〈W2〉請求之欄位無法再序列化', function() {

        //DEEP, 巢狀過深而JSON.stringify會拋錯之JSON文字(帶名為toJSON之鍵者走遞迴之序列化), 前提於案內斷言
        let DEEP = `{"toJSON":0,"a":${'['.repeat(5000)}${']'.repeat(5000)}}`
        let srv = null
        let c = null

        before(async function() {
            assert.throws(() => JSON.stringify(JSON.parse(DEEP)), RangeError)
            srv = await pool.boot({})
            c = await openWs(srv.port, 'u')
        })

        after(async function() {
            assert.ok(srv.alive())
            let c2 = await openWs(srv.port, 'u')
            assert.deepEqual((await c2.ask({ token: 'u', func: 'pub' })).rest, { output: 'pub' })
            c2.close()
            c.close()
        })

        //repliesTo, 送出一則原始文字後, 其後之正常呼叫得回覆前收到之全部回覆
        async function repliesTo(raw) {
            let n0 = c.msgs.length
            c.ws.send(raw)
            await c.ask({ token: 'u', func: 'pub' })
            return c.msgs.slice(n0, -1)
        }

        let rows = [
            ['token', `{"_id":"d","func":"pub","token":${DEEP}}`, Object.assign({ _id: 'd' }, NO_AUTH)],
            ['func', `{"_id":"d","token":"u","func":${DEEP}}`, Object.assign({ _id: 'd' }, NO_FUNC)],
            ['clientId', `{"_id":"d","token":"u","func":"pub","clientId":${DEEP}}`, { _id: 'd', output: 'pub' }],
            ['其他多餘鍵', `{"_id":"d","token":"u","func":"pub","other":${DEEP}}`, { _id: 'd', output: 'pub' }],
            ['input', `{"_id":"d","token":"u","func":"pub","input":${DEEP}}`, { _id: 'd', output: 'pub' }],
            ...[['正常函數', 'pub', 'u'], ['拋錯函數', 'boom', 'u'], ['不存在之函數', 'nope', 'u'], ['getFuncs', 'getFuncs', 'u'], ['不通過之token', 'pub', 'denied']].map(([name, func, token]) => {
                return [`_id(${name})`, `{"token":"${token}","func":"${func}","_id":${DEEP}}`, NO_SERIAL]
            }),
        ]
        for (let [name, raw, expected] of rows) {
            it(`深層之${name}: 恰一則回覆`, async function() {
                assert.deepEqual(await repliesTo(raw), [expected])
            })
        }

        it('非JSON、截斷之JSON、二進位、空字串: 不回覆, 不呼叫authenticate', async function() {
            await srv.sync()
            let n0 = srv.of('auth').length
            for (let raw of ['not json', '{"token":"u"', Buffer.from([0xff, 0x00, 0xfe]), '']) {
                assert.deepEqual(await repliesTo(raw), [], String(raw))
            }
            await srv.sync()
            assert.equal(srv.of('auth').length - n0, 4, 'only the four following valid calls')
        })
    })

})
