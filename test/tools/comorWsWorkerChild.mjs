//子行程之進入檔(由runChild執行): 於模擬之Web Worker環境建立使用端, 連往引數所給之網址並呼叫函數f
//環境: 有self與WorkerGlobalScope, 沒有window、document與Buffer; WebSocket用Node.js內建者(與瀏覽器同為以屬性接線, 文字框得字串, 二進位框得Blob)
//回報{ buffer, st, funcs, value, calls, errs }: buffer為本檔所見之Buffer之型別, st為建構之Promise之狀態, funcs為取得之函數名稱, value為wo.f(1)之結果, calls為依序被呼叫之回呼, errs為未捕捉之錯誤訊息
import { loadClient, waitUntil, wait } from './comorWsTools.mjs'


let errs = []
process.on('uncaughtException', function(err) {
    errs.push(err.message)
})


class WorkerGlobalScope {
    static [Symbol.hasInstance](v) {
        return v === globalThis
    }
}
Object.assign(globalThis, { self: globalThis, WorkerGlobalScope })


async function main() {
    let Client = await loadClient()

    //Buffer, 只有Node.js內建模組(其WebSocket須用)取得到, 其餘程式碼取得undefined
    let { Buffer } = globalThis
    Object.defineProperty(globalThis, 'Buffer', {
        configurable: true,
        get: function() {
            let caller = new Error().stack.split('\n')[2]
            return /\bnode:/.test(caller) ? Buffer : undefined
        },
    })

    let r = { buffer: typeof globalThis.Buffer, st: 'pending', funcs: null, value: null, calls: [], errs }
    let opt = { url: process.argv[2], token: 'u' }
    for (let k of ['open', 'close', 'error', 'reconn']) {
        opt[k] = function() {
            r.calls.push(k)
        }
    }
    let pm = new Client(opt)
    pm.then(async function(wo) {
        r.funcs = Object.keys(wo)
        r.value = await wo.f(1)
        r.st = 'resolved'
    })
    try {
        await waitUntil(function() {
            return r.st !== 'pending'
        }, 'called', 8000)
    }
    catch (err) {
        //逾時者以st為pending回報
    }
    r.calls = r.calls.slice()
    await pm.close()
    await wait(20)
    process.send(r)
}
main()
