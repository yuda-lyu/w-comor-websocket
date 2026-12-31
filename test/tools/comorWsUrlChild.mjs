//子行程之進入檔(由runChild執行): 記錄使用端對各網址實際連往何處, 一律不連線
//引數: <node|browser> <網址清單之JSON> <隨機筆數>; 回報{ rows, stat }
//  rows: 清單內各網址之{ url, opened, err, timers, reads }; opened為各次開啟之連線{ secure, ipc, host, port, path, auth }, err為建構之Promise所reject之訊息(未reject者null), timers為建構時設定之計時器數, reads為讀到之其餘選項
//  stat: 固定種子之隨機網址之{ n, opened, refused, diffs, odds }; diffs為開啟處與該網址以URL解析所得不同者, odds為收拒不符規則者
//node: 攔net與tls之connect, 取實際連線之主機、埠與是否TLS, 路徑與帳密取自http(s).request之引數
//browser: 下層改用其瀏覽器建置檔, ws換為其瀏覽器入口, WebSocket換為只收下網址之替身
import net from 'net'
import tls from 'tls'
import http from 'http'
import https from 'https'
import { registerHooks, createRequire } from 'module'
import { pathToFileURL } from 'url'
import { loadClient, yieldLoop } from './comorWsTools.mjs'


let [mode, urls, count] = process.argv.slice(2)
let opened = []


//hookBrowser, 換成瀏覽器環境; 替身依規格於建立時對無法解析、協定不符或帶#之網址拋錯
function hookBrowser() {
    let fileOf = createRequire(import.meta.url).resolve
    let files = {
        'w-websocket-client/src/WWebsocketClient.mjs': fileOf('w-websocket-client/dist/w-websocket-client.umd.js'),
        'ws': fileOf('ws/package.json').replace(/package\.json$/, 'browser.js'),
    }
    registerHooks({
        resolve: function(specifier, context, nextResolve) {
            if (Object.hasOwn(files, specifier)) {
                return { url: pathToFileURL(files[specifier]).href, format: 'commonjs', shortCircuit: true }
            }
            return nextResolve(specifier, context)
        },
    })
    globalThis.window = globalThis
    globalThis.document = { URL: 'http://page.example:3000/app' } //與各網址之主機皆不同, 使改連頁面主機者看得出
    globalThis.WebSocket = class {
        constructor(url) {
            let u = new URL(url)
            let secure = ['wss:', 'https:'].includes(u.protocol)
            if (!['ws:', 'wss:', 'http:', 'https:'].includes(u.protocol) || u.href.includes('#')) {
                throw new SyntaxError('invalid url')
            }
            this.OPEN = 1
            this.CLOSED = 3
            this.readyState = 0
            let auth = u.username || u.password ? `${u.username}:${u.password}` : null
            opened.push({ secure, ipc: null, host: u.hostname, port: u.port || (secure ? '443' : '80'), path: u.pathname + u.search, auth })
        }

        close() {}
    }
}


//hookNode, 攔下連線: 回傳一個不連線而隨即關閉之socket
function hookNode() {
    for (let [m, secure] of [[net, false], [tls, true]]) {
        m.connect = function(o) {
            opened.push({ secure, ipc: o.path || null, host: o.host, port: String(o.port) })
            let sock = new net.Socket()
            setImmediate(function() {
                sock.destroy()
            })
            return sock
        }
    }
    for (let m of [http, https]) {
        let request = m.request
        m.request = function(o) {
            let r = request.call(this, o)
            Object.assign(opened[opened.length - 1], { path: o.path, auth: o.auth || null })
            return r
        }
    }
}


//one, 以url建立一個使用端並隨即關閉
async function one(Client, url) {
    let reads = []
    let opt = { url, token: 'T' }
    for (let k of ['open', 'close', 'error', 'reconn']) {
        Object.defineProperty(opt, k, {
            enumerable: true,
            get: function() {
                reads.push(k)
                return null
            },
        })
    }
    opened = []
    let timers = 0
    let orig = globalThis.setTimeout
    globalThis.setTimeout = function(...args) {
        timers++
        return orig(...args)
    }
    let pm = null
    try {
        pm = new Client(opt)
    }
    finally {
        globalThis.setTimeout = orig
    }
    let err = null
    pm.catch(function(e) {
        err = e.message
    })
    await Promise.resolve()
    await Promise.resolve()
    let row = { url, opened, err, timers, reads }
    pm.close()
    return row
}


//genRand, 固定種子之隨機網址
function genRand() {
    let hosts = ['srv', 'srv', 'srv', 'srv', 'b-c', 'd_e', '.x', '.y', ':2', '/p', '?q=1', 'a', '0', '1', '127', '127.0.0.1', '.', '..', ':', ':1', ':0', ':80', ':443', '@', '@@', '/', '//', '\\', '?', '#', '[', ']', '[::1]', '[1::]', '::', '%', '%2e', '%zz', '{', '}', '"', '\'', '`', ';', '$', '!', '*', ',', '=', '~', '&', '(', ')', '+', '-', '_', ' ', '\t', '\n', '中', 'ß', 'Σ', 'ＡＢ', '１', '。', '\u200b', '\u00ad', '①', 'xn--', 'xn--a', 'u:p@', 'x'.repeat(62), 'y'.repeat(63), 'z'.repeat(200), 'SRV', 'token=old', '&token=z', '\ud800', '|', '^', '<', '\u0000', '\u007f']
    let protocols = ['ws', 'ws', 'ws', 'ws', 'wss', 'WSS', ' ws', '\nws', 'http', 'https', 'ws+unix', 'ftp']
    let slashes = [...Array(16).fill('://'), ':', ':/', ':///', ':\\\\', '://\t']
    let seed = 20261224
    function rnd(list) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        return list[Math.floor(seed / 4294967296 * list.length)]
    }
    return function() {
        return rnd(protocols) + rnd(slashes) + Array.from({ length: rnd([1, 2, 2, 3, 3, 4, 5]) }, () => rnd(hosts)).join('')
    }
}


//isGood, 該網址是否應開啟連線: 空白、控制字元與格式字元(頭尾空白除外)、協定後之斜線由原字串判斷(URL之解析會略去定位、換行與主機內之格式字元, 亦不計較斜線數), 其餘以URL解析後逐項判斷
function isGood(url, u) {
    url = url.trim()
    if (Array.from(url).some((c) => c < '!' || (c > '~' && c < '\u00a1') || c.trim() === '' || /\p{Cf}/u.test(c))) {
        return false
    }
    if (u === null || !['ws:', 'wss:'].includes(u.protocol) || u.port === '0' || u.hash !== '') {
        return false
    }

    //lead, 協定之冒號後連續之斜線與反斜線, 須恰為//
    let lead = /^[/\\]*/.exec(url.slice(url.indexOf(':') + 1))[0]
    if (lead !== '//') {
        return false
    }

    if (net.isIPv6(u.hostname.slice(1, -1)) && u.hostname.startsWith('[')) {
        return true
    }
    let segs = u.hostname.split('.')
    return u.hostname.length <= 253 && segs.every((s) => s.length <= 63) && segs.join('').replace(/[\w-]/g, '') === ''
}


async function main() {
    if (mode === 'browser') {
        hookBrowser()
    }
    else {
        hookNode()
    }
    let Client = await loadClient()

    let rows = []
    for (let url of JSON.parse(urls)) {
        rows.push(await one(Client, url))
    }

    let stat = { n: Number(count), opened: 0, refused: 0, diffs: [], odds: [] }
    let next = genRand()
    for (let i = 0; i < stat.n; i++) {
        let url = next()
        let u = URL.canParse(url) ? new URL(url) : null
        let r = await one(Client, url)
        if ((r.opened.length === 1) !== isGood(url, u) || r.opened.length > 1) {
            stat.odds.push(url)
        }
        if (r.opened.length === 0) {
            stat.refused++
        }
        else {
            stat.opened++
            let o = r.opened[0]
            let secure = u.protocol === 'wss:'
            let query = o.path.slice(o.path.indexOf('?'))
            let want = new URLSearchParams(u.search)
            want.delete('token')
            let got = new URLSearchParams(query)
            let tokens = got.getAll('token').join()
            got.delete('token')
            let same = o.ipc === null && o.secure === secure && o.host === (mode === 'browser' ? u.hostname : u.hostname.replace(/^\[|\]$/g, '')) && o.port === (u.port || (secure ? '443' : '80')) &&
                o.path.split('?')[0] === u.pathname && tokens === 'T' && got.toString() === want.toString()
            if (!same) {
                stat.diffs.push([url, o])
            }
        }
        if (i % 200 === 0) {
            await yieldLoop() //放行已攔下之連線之收尾
        }
    }
    process.send({ rows, stat: { ...stat, diffs: stat.diffs.slice(0, 20), odds: stat.odds.slice(0, 20) } })
}
main()
