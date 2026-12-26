//測試輔助: 於本行程內起本套件之伺服器與使用者端(只連127.0.0.1), 皆登記而由closeAll一併關閉; 要驗行程是否存活者用comorWsTools.mjs之子行程伺服器
import http from 'http'
import assert from 'assert/strict'
import { pathToFileURL } from 'url'
import { HOST, srcFile, loadClient } from './comorWsTools.mjs'


//TAG, 伺服器端診斷標籤之前綴
export let TAG = 'w-comor-websocket WComorWebsocketServer'


let ends = []


//defer, 登記收尾函數
export function defer(fn) {
    ends.push(fn)
}


//closeAll, 依登記之相反次序執行收尾函數, 於每個測試結束時呼叫
export async function closeAll() {
    for (let fn of ends.splice(0).reverse()) {
        await fn()
    }
}


//mkSink, 收下funLog之各次引數
export function mkSink() {
    let r = { msgs: [], infos: [], errs: [] }
    r.fn = function(msg, info, err) {
        r.msgs.push(msg)
        r.infos.push(info)
        r.errs.push(err)
    }
    return r
}


//newServer, 以opt建構伺服器並等其結果, 期間不輸出[Server running at]
export async function newServer(opt) {
    let { default: WComorWebsocketServer } = await import(pathToFileURL(srcFile('server')).href)
    let log = console.log
    console.log = function(...args) {
        if (!String(args[0]).startsWith('Server running at: ')) {
            log(...args)
        }
    }
    try {
        return await new WComorWebsocketServer(opt)
    }
    finally {
        console.log = log
    }
}


//lib, 起一個伺服器: 只聽本機、埠由系統配發、一律通過驗證、不輸出紀錄, 各鍵可由opt改寫; 回傳{ port, close, url }
export async function lib(opt = {}) {
    let srv = await newServer({ port: 0, host: HOST, authenticate: () => true, funLog: () => {}, ...opt })
    defer(srv.close)
    return { ...srv, url: `ws://${HOST}:${srv.port}` }
}


//client, 建立一個使用者端, c為各回呼之次數與收到之錯誤; 各回呼可由opt改寫
export async function client(url, opt = {}) {
    let Client = await loadClient()
    let c = { open: 0, close: 0, reconn: 0, errors: [] }
    let pm = new Client({
        url,
        token: 'u',
        open: () => c.open++,
        close: () => c.close++,
        reconn: () => c.reconn++,
        error: (err) => c.errors.push(err),
        ...opt,
    })
    defer(pm.close)
    return { pm, c }
}


//spyCreate, 計次http.createServer之呼叫(伺服器端於選項檢查通過後才呼叫)
export function spyCreate() {
    let orig = http.createServer
    let r = {
        n: 0,
        restore: function() {
            http.createServer = orig
        },
    }
    http.createServer = function(...args) {
        r.n++
        return orig.apply(this, args)
    }
    return r
}


//assertCallErr, 一次呼叫(settle之結果)須以指定之code與訊息被拒絕
export function assertCallErr(st, code, message) {
    assert.equal(st.state, 'rejected')
    assert.deepEqual([st.error.code, st.error.message], [code, message])
}
