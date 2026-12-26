//測試輔助: 載入受測原始碼(可由環境變數指到他版本之src, 供修前紅與新舊互通)、子行程伺服器(隱藏視窗, 只連127.0.0.1)、原生ws與net使用者端(送出任意框)、夾具伺服器、未處理rejection收集器、事件監聽器之攔截器、使用者端副本(下層換為替身)
import fs from 'fs'
import net from 'net'
import http from 'http'
import path from 'path'
import { spawn, fork } from 'child_process'
import { fileURLToPath, pathToFileURL } from 'url'
import WebSocket, { WebSocketServer } from 'ws'
import crypto from 'crypto'
import EventEmitter from 'eventemitter3'


//HOST, 測試一律只綁本機回送位址
export let HOST = '127.0.0.1'


//ROOT, 套件根目錄
let ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')


//CHILD, 子行程伺服器腳本
export let CHILD = path.join(ROOT, 'test', 'tools', 'comorWsChild.mjs')


//srcFile, 受測原始碼之檔案路徑: 預設為本套件src; 環境變數CW_SERVER_SRC與CW_CLIENT_SRC可分別指到他版本之src夾(修前紅、新舊互通用)
export function srcFile(kind) {
    let name = kind === 'server' ? 'WComorWebsocketServer.mjs' : 'WComorWebsocketClient.mjs'
    let env = kind === 'server' ? process.env.CW_SERVER_SRC : process.env.CW_CLIENT_SRC
    let base = env ? path.resolve(env) : path.join(ROOT, 'src')
    return path.join(base, name)
}


//loadClient, 載入使用者端
export async function loadClient() {
    let m = await import(pathToFileURL(srcFile('client')).href)
    return m.default
}


export function wait(ms) {
    return new Promise(function(resolve) {
        setTimeout(resolve, ms)
    })
}


//yieldLoop, 讓出事件迴圈兩輪, 使已排入之微任務與setImmediate回呼先執行
export async function yieldLoop() {
    await new Promise(function(resolve) {
        setImmediate(resolve)
    })
    await new Promise(function(resolve) {
        setImmediate(resolve)
    })
}


//waitUntil, 以可觀察條件同步(輪詢條件函數, 逾時拋錯), 不以固定延時後即斷言
export async function waitUntil(fn, msg, ms = 5000) {
    let t0 = Date.now()
    while (!fn()) {
        if (Date.now() - t0 > ms) {
            throw new Error(`timeout: ${msg}`)
        }
        await wait(5)
    }
}


//freePort, 以作業系統配發之空閒埠(listen(0)後關閉再傳入)
export function freePort() {
    return new Promise(function(resolve, reject) {
        let s = net.createServer()
        s.once('error', reject)
        s.listen(0, HOST, function() {
            let port = s.address().port
            s.close(function() {
                resolve(port)
            })
        })
    })
}


//occupy, 占住一個埠(接受連線但不處理, 使其後綁同埠之伺服器得EADDRINUSE)
export async function occupy() {
    let port = await freePort()
    let s = net.createServer(function(sock) {
        sock.on('error', function() {})
    })
    await new Promise(function(resolve, reject) {
        s.once('error', reject)
        s.listen(port, HOST, resolve)
    })
    return {
        port,
        close: function() {
            return new Promise(function(resolve) {
                s.close(function() {
                    resolve()
                })
            })
        },
    }
}


//PROC_MS, 等子行程啟動完成或結束之上限(毫秒): 主機滿載時起一個node行程可逾8秒, 此非受測之時間, 故與訊息往返之等待(waitUntil與waitEvent之預設)分開, 並小於各檔單案之時限(30秒)
let PROC_MS = 25000


//children, 本測試檔啟動之全部子行程(測試結束時一律收掉)
let children = new Set()


//killAll, 結束本檔啟動之全部子行程
export async function killAll() {
    let list = Array.from(children)
    for (let c of list) {
        if (c.alive()) {
            c.child.kill()
        }
    }
    for (let c of list) {
        await c.exited
        children.delete(c)
    }
}


//viewOf, 對一組事件之查詢: 等候、計數與逐筆取用
function viewOf(events, base) {
    return {
        events,
        //waitEvent, 等符合條件之事件
        waitEvent: async function(pred, msg, ms = 8000) {
            let hit
            await waitUntil(function() {
                hit = events.find(pred)
                return hit !== undefined || !base.alive()
            }, msg || 'child event', ms)
            if (hit === undefined) {
                throw new Error(`child exited before event: ${msg || ''} stderr=${base.err.slice(0, 300)}`)
            }
            return hit
        },
        //count, 符合條件之事件數
        count: function(pred) {
            return events.filter(pred).length
        },
        //of, 某種事件之全部
        of: function(ev) {
            return events.filter(function(e) {
                return e.ev === ev
            })
        },
    }
}


//spawnChild, 起子行程(腳本為comorWsChild.mjs, 設定經環境變數CW_CFG傳入), 其事件帶id者另分送至subs
function spawnChild(cfg) {
    let child = spawn(process.execPath, [CHILD], {
        env: Object.assign({}, process.env, { CW_CFG: JSON.stringify(cfg) }),
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
    })
    let events = []
    let subs = new Map()
    let err = ''
    let buf = ''
    child.stdout.on('data', function(d) {
        buf += d.toString('utf8')
        let lines = buf.split(/\r?\n/)
        buf = lines.pop()
        for (let line of lines) {
            let o = null
            try {
                o = JSON.parse(line)
            }
            catch (e) {
                o = null
            }
            if (o !== null && typeof o === 'object' && typeof o.ev === 'string') {
                events.push(o)
                if (subs.has(o.id)) {
                    subs.get(o.id).push(o)
                }
            }
            else {
                events.push({ ev: 'out', line })
            }
        }
    })
    child.stderr.on('data', function(d) {
        err += d.toString('utf8')
    })
    child.stdin.on('error', function() {})
    let exited = new Promise(function(resolve) {
        child.on('exit', function(code, signal) {
            resolve({ code, signal, at: Date.now() })
        })
    })
    let base = {
        child,
        pid: child.pid,
        subs,
        get err() {
            return err
        },
        exited,
        //alive, 子行程是否仍在執行(離開碼為null)
        alive: function() {
            return child.exitCode === null && child.signalCode === null
        },
        //cmd, 送出一個指令
        cmd: function(o) {
            child.stdin.write(JSON.stringify(o) + '\n')
        },
        //quit, 要求子行程結束並回傳其離開碼
        quit: async function() {
            if (base.alive()) {
                try {
                    child.stdin.write('quit\n')
                }
                catch (e) {
                    //已結束
                }
            }
            let timer = null //子行程先結束者須清除, 否則測試行程多留PROC_MS才結束
            let r = await Promise.race([exited, new Promise(function(resolve) {
                timer = setTimeout(resolve, PROC_MS, null)
            })])
            clearTimeout(timer)
            if (r === null) {
                child.kill()
                r = await exited
                r.forced = true
            }
            return r
        },
    }
    Object.assign(base, viewOf(events, base))
    children.add(base)
    return base
}


//serverApi, 子行程內一個伺服器之操作; id為空字串者即該子行程唯一之伺服器
let syncSeq = 0
function serverApi(base, view, id, port) {
    let api = Object.assign(Object.create(base), view, {
        port,
        //ctor, 等建構結果(ok為false表示opt無效或監聽失敗)
        ctor: function() {
            return api.waitEvent(function(e) {
                return e.ev === 'ctor'
            }, 'ctor', PROC_MS)
        },
        //ready, 等伺服器開始監聽且建構結果已回報, 並取得實際之埠
        ready: async function() {
            let e = await api.waitEvent(function(e) {
                return e.ev === 'listening' || (e.ev === 'ctor' && !e.ok)
            }, 'server listening', PROC_MS)
            if (e.ev === 'ctor') {
                throw new Error(`server is not started: ${e.message}`) //建構已失敗者不必等到時限
            }
            await api.ctor()
            api.port = e.port
            return api
        },
        //sync, 同步子行程之stdout: 其前已輸出之事件於返回時皆已讀入(ws連線與stdout為兩條通道, 無先後保證)
        sync: async function() {
            syncSeq++
            let n = syncSeq
            base.cmd({ cmd: 'sync', id, n })
            await api.waitEvent(function(e) {
                return e.ev === 'sync' && e.n === n
            }, 'sync')
        },
        //closeServer, 呼叫伺服器之close()並等其完成, 回傳closed事件
        closeServer: async function(o = {}) {
            base.cmd(Object.assign({ cmd: 'close', id }, o))
            return api.waitEvent(function(e) {
                return e.ev === 'closed'
            }, 'server closed')
        },
        //emitError, 使該伺服器於啟動後發出error
        emitError: function() {
            base.cmd({ cmd: 'emitError', id })
        },
    })
    return api
}


//childCfg, 傳給子行程之設定; ovr.port為實際綁定之埠(未給則配一個空閒埠), ovr.real為true者不改寫listen之引數(由cfg.opt之port與host決定)
async function childCfg(cfg, ovr) {
    let port = ovr.real ? 0 : (ovr.port !== undefined ? ovr.port : await freePort())
    return Object.assign({}, cfg, { src: srcFile('server') }, port ? { forcePort: port } : {})
}


//runChild, 執行本夾之子行程腳本(以process.send回報一次)並取得其回報; 未回報即結束或逾時者拋錯
export async function runChild(name, args) {
    let child = fork(path.join(ROOT, 'test', 'tools', name), args, { execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true })
    let err = ''
    let msg = null
    child.stderr.on('data', function(d) {
        err += d.toString('utf8')
    })
    child.on('message', function(m) {
        msg = m
    })
    let closed = false
    child.on('close', function() {
        closed = true
    })
    try {
        await waitUntil(function() {
            return msg !== null || closed
        }, `report of ${name}`, 50000)
        if (msg === null) {
            throw new Error(`${name} ended without a report: ${err.slice(0, 500)}`)
        }
        return msg
    }
    finally {
        child.kill()
        await waitUntil(function() {
            return closed
        }, `${name} ended`, PROC_MS)
    }
}


//startChild, 於子行程起一個本套件伺服器
//cfg: { opt: 覆寫opt之JSON值(`{ $ref: 'undefined'|'NaN'|'Infinity'|'instance' }`表特殊值, 見comorWsChild.mjs之decode), onClientChange: 'ok'|'throw'|'reject'|'none', auth: 是否給authenticate(預設是), filter: 是否給filterFuncs(預設是), funLog: 是否給funLog(預設是), extra: 另加之函數 }
export async function startChild(cfg = {}, ovr = {}) {
    let full = await childCfg(cfg, ovr)
    let base = spawnChild(full)
    return serverApi(base, viewOf(base.events, base), '', full.forcePort)
}


//startPool, 起一個可容納多個伺服器之子行程, boot(cfg, ovr)於其內建立一個並等其監聽, tryBoot只等建構結果
export function startPool(cfg = {}) {
    let base = spawnChild(Object.assign({}, cfg, { pool: true }))
    let n = 0
    let tryBoot = async function(cfg = {}, ovr = {}) {
        n++
        let id = `s${n}`
        let full = await childCfg(cfg, ovr)
        let events = []
        base.subs.set(id, events)
        base.cmd({ cmd: 'boot', id, cfg: full })
        let api = serverApi(base, viewOf(events, base), id, full.forcePort)
        await api.ctor()
        return api
    }
    return Object.assign(Object.create(base), {
        tryBoot,
        boot: async function(cfg, ovr) {
            let api = await tryBoot(cfg, ovr)
            return api.ready()
        },
    })
}


//openWs, 以ws套件連線(不經本套件使用者端), 用於送出任意遠端訊息並收集回覆
export async function openWs(port, token = 'u', opt = {}) {
    let query = opt.query !== undefined ? opt.query : `?token=${encodeURIComponent(token)}`
    let ws = new WebSocket(`ws://${HOST}:${port}/${query}`, opt.ws)
    let msgs = [] //收到之訊息(已JSON.parse, 無法解析者為undefined)
    let raws = [] //收到之原始字串
    let closed = false
    let closeCode = null
    let errors = []
    ws.on('message', function(m) {
        let s = Buffer.from(m).toString('utf8')
        raws.push(s)
        try {
            msgs.push(JSON.parse(s))
        }
        catch (e) {
            msgs.push(undefined)
        }
    })
    ws.on('close', function(code) {
        closed = true
        closeCode = code
    })
    ws.on('error', function(e) {
        errors.push(e)
    })
    await new Promise(function(resolve, reject) {
        ws.once('open', resolve)
        ws.once('unexpected-response', function(req, res) {
            reject(Object.assign(new Error(`unexpected response ${res.statusCode}`), { statusCode: res.statusCode }))
            res.resume()
        })
        ws.once('error', reject)
    })
    let api = {
        ws,
        msgs,
        raws,
        errors,
        isClosed: function() {
            return closed
        },
        closeCode: function() {
            return closeCode
        },
        send: function(v) {
            ws.send(typeof v === 'string' ? v : JSON.stringify(v))
        },
        close: function() {
            ws.close()
        },
        waitMsg: async function(pred, ms = 5000) {
            let hit
            await waitUntil(function() {
                hit = msgs.find(function(m) {
                    return m !== undefined && pred(m)
                })
                return hit !== undefined
            }, 'message from server', ms)
            return hit
        },
        waitClosed: async function(ms = 5000) {
            await waitUntil(function() {
                return closed
            }, 'connection closed', ms)
        },
    }
    let n = 0
    //rpc, 送出一次呼叫並等其回覆
    api.rpc = async function(func, input, tk = token, ms = 5000) {
        n++
        let _id = `id-${n}-${Math.random().toString(36).slice(2, 8)}`
        api.send({ token: tk, _id, func, input })
        return api.waitMsg(function(m) {
            return m._id === _id
        }, ms)
    }
    //ask, 送出一則自訂欄位之請求(_id未給者自動帶入), 回傳其回覆之全部內容與原始文字
    api.ask = async function(o, ms = 5000) {
        n++
        let _id = `ask-${n}`
        api.send(Object.assign({ _id }, o))
        let r = await api.waitMsg(function(m) {
            return m._id === _id
        }, ms)
        let rest = Object.assign({}, r)
        delete rest._id
        return { rest, raw: raws[msgs.indexOf(r)] }
    }
    return api
}


//tryOpenWs, 嘗試連線, 回傳{ ok, statusCode }(握手被拒時ok為false)
export async function tryOpenWs(port, token) {
    try {
        let c = await openWs(port, token)
        c.close()
        return { ok: true }
    }
    catch (err) {
        return { ok: false, statusCode: err.statusCode, message: err.message }
    }
}


//mask, 以4位元組遮罩鍵遮罩payload
function maskBuf(payload, key) {
    let out = Buffer.alloc(payload.length)
    for (let i = 0; i < payload.length; i++) {
        out[i] = payload[i] ^ key[i % 4]
    }
    return out
}


//frame, 組一個WebSocket框: { opcode, payload(Buffer), masked, fin, rsv(0~7) }
export function frame(o = {}) {
    let opcode = o.opcode !== undefined ? o.opcode : 1
    let payload = Buffer.isBuffer(o.payload) ? o.payload : Buffer.from(o.payload !== undefined ? o.payload : '', 'utf8')
    let masked = o.masked !== false
    let fin = o.fin !== false
    let rsv = o.rsv || 0
    let b0 = (fin ? 0x80 : 0) | ((rsv & 7) << 4) | (opcode & 0x0f)
    let len = payload.length
    let head
    if (len < 126) {
        head = Buffer.from([b0, (masked ? 0x80 : 0) | len])
    }
    else if (len < 65536) {
        head = Buffer.from([b0, (masked ? 0x80 : 0) | 126, len >> 8, len & 255])
    }
    else {
        head = Buffer.alloc(10)
        head[0] = b0
        head[1] = (masked ? 0x80 : 0) | 127
        head.writeBigUInt64BE(BigInt(len), 2)
    }
    if (!masked) {
        return Buffer.concat([head, payload])
    }
    let key = crypto.randomBytes(4)
    return Buffer.concat([head, key, maskBuf(payload, key)])
}


//openNet, 以net自行完成握手(不經ws套件), 可送出任意位元組; 回傳 { sock, data(收到之原始位元組), send, close, waitClose }
export async function openNet(port, query = '?token=u') {
    let sock = net.connect(port, HOST)
    sock.on('error', function() {})
    let chunks = []
    let closed = false
    sock.on('data', function(d) {
        chunks.push(d)
    })
    sock.on('close', function() {
        closed = true
    })
    await new Promise(function(resolve, reject) {
        sock.once('connect', resolve)
        sock.once('error', reject)
    })
    sock.write(`GET /${query} HTTP/1.1\r\nHost: ${HOST}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`)
    await waitUntil(function() {
        return Buffer.concat(chunks).toString('latin1').includes('\r\n\r\n') || closed
    }, 'handshake response')
    let head = Buffer.concat(chunks).toString('latin1')
    return {
        sock,
        status: Number((head.match(/^HTTP\/1\.1 (\d+)/) || [])[1]),
        //data, 至今收到之全部位元組(含握手之回應)
        data: function() {
            return Buffer.concat(chunks)
        },
        send: function(buf) {
            sock.write(buf)
        },
        isClosed: function() {
            return closed
        },
        waitClose: async function(ms = 5000) {
            await waitUntil(function() {
                return closed
            }, 'socket closed', ms)
        },
        close: function() {
            sock.destroy()
        },
    }
}


//startFixture, 夾具伺服器(以ws套件自建, 不是本套件): 用於驗證使用者端行為; handler(wsc, req, api)可自訂回覆; 回傳 { port, url, clients, requests, close, terminateAll }; 建立後即登記, 由closeFixtures一併關閉
export async function startFixture(handler, opt = {}) {
    let port = opt.port !== undefined ? opt.port : await freePort()
    let requests = [] //握手之req.url
    let clients = []
    let wss = new WebSocketServer({
        port,
        host: HOST,
        verifyClient: opt.verifyClient,
    })
    wss.on('error', function() {})
    wss.on('connection', function(wsc, req) {
        wsc.on('error', function() {})
        clients.push(wsc)
        requests.push(req.url)
        handler(wsc, req, api)
    })
    await new Promise(function(resolve, reject) {
        wss.once('listening', resolve)
        wss.once('error', reject)
    })
    let api = {
        port,
        url: `ws://${HOST}:${port}`,
        clients,
        requests,
        wss,
        terminateAll: function() {
            for (let c of clients) {
                c.terminate()
            }
        },
        close: function() {
            return new Promise(function(resolve) {
                for (let c of clients) {
                    c.terminate()
                }
                wss.close(function() {
                    resolve()
                })
            })
        },
    }
    fixtures.push(api)
    return api
}


//funcsReply, 標準之getFuncs回覆(夾具伺服器用)
export function funcsReply(msg, funcs) {
    return JSON.stringify({ token: msg.token, _id: msg._id, func: msg.func, output: { sys: 'sys', funcs } })
}


//reply, 夾具伺服器對一則請求之回覆
export function reply(wsc, msg, extra) {
    wsc.send(JSON.stringify(Object.assign({ token: msg.token, _id: msg._id, func: msg.func }, extra)))
}


//fixtures, 由startFixture、serve、startMute建立之夾具伺服器, 於每個測試結束時以closeFixtures一併關閉
let fixtures = []
export async function closeFixtures() {
    for (let f of fixtures.splice(0)) {
        await f.close()
    }
}


//serve, 起夾具伺服器: table[func](wsc, msg, f)自訂回覆(未列者不回覆), names為getFuncs回覆之函數名稱(或函數(wsc, msg)自訂回覆); f.msgs為收到之全部請求, f.hold為true時握手暫不放行
export async function serve(table = {}, names = null) {
    let msgs = []
    let pend = []
    let allow = true //握手放行之判定值(夾具一律放行)
    let f = null
    f = await startFixture(function(wsc) {
        wsc.on('message', function(m) {
            let msg = null
            try {
                msg = JSON.parse(Buffer.from(m).toString('utf8'))
            }
            catch (err) {
                return
            }
            msgs.push(msg)
            if (msg.func === 'getFuncs') {
                if (typeof names === 'function') {
                    names(wsc, msg, f)
                }
                else {
                    wsc.send(funcsReply(msg, names === null ? Object.keys(table) : names))
                }
                return
            }
            let h = table[msg.func]
            if (h) {
                h(wsc, msg, f)
            }
        })
    }, {
        verifyClient: function(info, cb) {
            f.attempts++
            if (f.hold) {
                pend.push(cb)
            }
            else {
                cb(allow)
            }
        },
    })
    f.msgs = msgs
    f.attempts = 0 //收到之握手數(含尚未放行者)
    f.hold = false
    f.release = function() {
        f.hold = false
        for (let cb of pend.splice(0)) {
            cb(allow)
        }
    }
    //close, 關閉前先放行被扣住之握手(否則其連線不在clients內, 伺服器無法關閉)
    let origClose = f.close
    f.close = function() {
        f.release()
        return origClose()
    }
    f.callsOf = function(func) {
        return msgs.filter(function(m) {
            return m.func === func
        })
    }
    return f
}


//startMute, 夾具伺服器: 完成握手後不再回應任何框(含不回關閉框); 回傳 { url, attempts(), close }
export async function startMute() {
    let n = 0
    let socks = []
    let s = http.createServer()
    s.on('upgrade', function(req, sock) {
        n++
        socks.push(sock)
        sock.on('error', function() {})
        let accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
        sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
        sock.resume()
    })
    await new Promise(function(resolve, reject) {
        s.once('error', reject)
        s.listen(0, HOST, resolve)
    })
    let f = {
        url: `ws://${HOST}:${s.address().port}`,
        attempts: function() {
            return n
        },
        close: function() {
            return new Promise(function(resolve) {
                for (let sock of socks) {
                    sock.destroy()
                }
                s.close(resolve)
            })
        },
    }
    fixtures.push(f)
    return f
}


//watchUnhandled, 收集未處理之rejection(mocha不判案內產生之unhandledRejection為失敗, 須自行收集; 同一rejection可能收到2次, 以Set去重)
export function watchUnhandled() {
    let got = []
    function h(reason) {
        got.push(reason)
    }
    process.on('unhandledRejection', h)
    return {
        got,
        //stop, 讓出事件迴圈後停止收集, 回傳去重後之rejection數
        stop: async function() {
            await yieldLoop()
            process.off('unhandledRejection', h)
            return new Set(got).size
        },
    }
}


//spyEvem, 攔截使用者端之事件監聽(eventemitter3): 記錄有登記過監聽之實例, 供斷言呼叫落定後不殘留以_id為名之監聽器
export function spyEvem() {
    let origOn = EventEmitter.prototype.on
    let insts = new Set()
    EventEmitter.prototype.on = function(name, fn, ctx) {
        insts.add(this)
        return origOn.call(this, name, fn, ctx)
    }
    return {
        insts,
        //leftover, 殘留之監聽事件名稱(全部實例合計)
        leftover: function() {
            let out = []
            for (let e of insts) {
                out.push(...e.eventNames().map(String))
            }
            return out
        },
        restore: function() {
            EventEmitter.prototype.on = origOn
        },
    }
}


//spyHttpRequest, 攔截ws使用者端之http.request: 記錄連往onlyPort(預設8080, 即套件之預設埠)之請求之主機、埠、路徑, 並改連到redirect埠(使預設網址之測試不連本機他服務); 連往其他埠者不記錄亦不改動
export function spyHttpRequest(redirectPort, onlyPort = 8080) {
    let orig = http.request
    let calls = []
    http.request = function(o, ...rest) {
        if (o !== null && typeof o === 'object' && Number(o.port) === onlyPort) {
            calls.push({ host: o.hostname || o.host, port: Number(o.port), path: o.path })
            let o2 = Object.assign({}, o, { hostname: HOST, host: HOST, port: redirectPort })
            return orig.call(http, o2, ...rest)
        }
        return orig.call(http, o, ...rest)
    }
    return {
        calls,
        restore: function() {
            http.request = orig
        },
    }
}


//spyPendings, 攔截Map.prototype.set以記錄曾以字串為鍵登記過之Map實例, 供斷言某_id已不在任何登記表內(使用者端之待回覆表為內部私有, 無法直接觀察)
export function spyPendings() {
    let origSet = Map.prototype.set
    let maps = new Set()
    // eslint-disable-next-line no-extend-native
    Map.prototype.set = function(k, v) {
        if (typeof k === 'string') {
            maps.add(this)
        }
        return origSet.call(this, k, v)
    }
    return {
        //has, 任一記錄過之Map是否仍含此_id
        has: function(id) {
            for (let m of maps) {
                if (m.has(id)) {
                    return true
                }
            }
            return false
        },
        restore: function() {
            // eslint-disable-next-line no-extend-native
            Map.prototype.set = origSet
        },
    }
}


//trackReconn, 追蹤使用者端之計時器(1秒之重連與2秒之關閉等待; 以呼叫堆疊含WComorWebsocketClient辨識, 不影響他處之setTimeout): 重連計時器改為unref, 每個測試結束時清除並於其後暫停排程(inert), 下一個測試開始時恢復, 使未呼叫close()之使用者端不使行程無法結束; 已觸發與已被clearTimeout清除者不計
export function trackReconn() {
    let orig = global.setTimeout
    let origClear = global.clearTimeout
    let timers = new Set()
    let stopped = false
    global.setTimeout = function(fn, ms, ...rest) {
        if ((ms === 1000 || ms === 2000) && /WComorWebsocketClient/.test(new Error().stack || '')) {
            if (ms === 1000 && stopped) {
                return orig(function() {}, 0)
            }
            let t = orig(function() {
                timers.delete(t)
                fn()
            }, ms, ...rest)
            if (ms === 1000) {
                t.unref()
            }
            timers.add(t)
            return t
        }
        return orig(fn, ms, ...rest)
    }
    global.clearTimeout = function(t) {
        timers.delete(t)
        return origClear(t)
    }
    function clearAll() {
        for (let t of timers) {
            origClear(t)
        }
        timers.clear()
    }
    return {
        //begin, 測試開始: 恢復排程
        begin: function() {
            stopped = false
        },
        //endTest, 測試結束: 清除計時器並暫停重連之排程(已在途之連線嘗試於數毫秒內落定, 其後不再排程)
        endTest: async function() {
            stopped = true
            clearAll()
            await wait(40)
            clearAll()
        },
        //pending, 尚未觸發亦未被清除之計時器數
        pending: function() {
            return timers.size
        },
        restore: function() {
            stopped = true
            clearAll()
            global.setTimeout = orig
            global.clearTimeout = origClear
        },
    }
}


//makeMirror, 於test/_tmp/<name>/建立使用端副本(受測原始碼, 只把下層之匯入來源換為同夾之替身下層; 其餘相依向上解析至本庫之node_modules), 回傳{ Client, remove }
export async function makeMirror(name) {
    let dir = path.join(ROOT, 'test', '_tmp', name)
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir, { recursive: true })
    let imp = `from 'w-websocket-client/src/WWebsocketClient.mjs'`
    let code = fs.readFileSync(srcFile('client'), 'utf8')
    if (code.split(imp).length !== 2) {
        throw new Error('the import of the downstream must appear exactly once in the tested source')
    }
    fs.writeFileSync(path.join(dir, 'WComorWebsocketClient.mjs'), code.replace(imp, `from './comorWsStubWsc.mjs'`))
    fs.copyFileSync(path.join(ROOT, 'test', 'tools', 'comorWsStubWsc.mjs'), path.join(dir, 'comorWsStubWsc.mjs'))
    fs.cpSync(path.join(path.dirname(srcFile('client')), 'util'), path.join(dir, 'util'), { recursive: true })
    let m = await import(pathToFileURL(path.join(dir, 'WComorWebsocketClient.mjs')).href)
    return {
        Client: m.default,
        remove: function() {
            delete globalThis.__cwStubPlan
            fs.rmSync(dir, { recursive: true, force: true })
            try {
                fs.rmdirSync(path.dirname(dir)) //test/_tmp 已空才移除
            }
            catch (err) {
                //非空(他測試使用中)或已不存在
            }
        },
    }
}


//settle, 等一個Promise落定(逾時拋錯, 使永不落定之呼叫以明確訊息失敗), 回傳{ state, value, error }
export async function settle(p, ms = 3000) {
    let st = { state: 'pending' }
    p.then(function(v) {
        st = { state: 'resolved', value: v }
    }, function(e) {
        st = { state: 'rejected', error: e }
    })
    await waitUntil(function() {
        return st.state !== 'pending'
    }, 'call settled', ms)
    return st
}


//stillPending, 觀察一段時間後該Promise是否仍未落定(否定斷言用, 僅作短暫觀察窗)
export async function stillPending(p, ms = 300) {
    let done = false
    p.then(function() {
        done = true
    }, function() {
        done = true
    })
    await wait(ms)
    return !done
}


//isGone, 以PID確認行程已不存在
export function isGone(pid) {
    try {
        process.kill(pid, 0)
        return false
    }
    catch (err) {
        return err.code === 'ESRCH'
    }
}


export { WebSocket }
