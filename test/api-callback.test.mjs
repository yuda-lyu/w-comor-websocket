//api層: 使用端之回呼(open、close、error、reconn)拋錯, 與於回呼內關閉
//規則帳本(sgud/rule/rulebook_client.md)〈C5〉〈C7〉
import assert from 'assert/strict'
import { runChild } from './tools/comorWsTools.mjs'


//拋錯者: 例外照樣浮現(下一輪事件迴圈原樣拋出, 為同一個物件), 不打斷本套件之重連、取得名單與各呼叫之落定
//於回呼內呼叫close()者(含其後拋錯者): 不再有任何回呼, 不再重連
//各案於同一個子行程內同時進行(test/tools/comorWsCallbackChild.mjs), 拋出之例外由該行程之uncaughtException收下


let OK = 2 //f(1)之結果
let FAIL = 'W_COMOR_DISCONNECTED' //送出失敗之呼叫


//各站點, 與該站點拋錯、關閉時[依序收到之回呼, 各次呼叫之結果]; error有三個站點: 連線失敗、取得函數名單失敗、送出失敗
let SITES = [
    { site: 'open', throwing: [['open', 'close', 'reconn', 'open'], [OK, OK]], closing: [['open'], []] },
    { site: 'close', throwing: [['open', 'close', 'reconn', 'open'], [OK, OK]], closing: [['open', 'close'], [OK]] },
    { site: 'error 連線', throwing: [['error', 'close', 'reconn', 'open'], [OK]], closing: [['error'], []] },
    { site: 'error 取得名單', throwing: [['open', 'error', 'close', 'reconn', 'open'], [OK]], closing: [['open', 'error'], []] },
    { site: 'error 送出', throwing: [['open', 'error', 'close', 'reconn', 'open'], [OK, FAIL, OK]], closing: [['open', 'error'], [OK, FAIL]] },
    { site: 'reconn', throwing: [['open', 'close', 'reconn', 'open'], [OK, OK]], closing: [['open', 'close', 'reconn'], [OK]] },
]


describe('api-callback: 使用端之回呼拋錯, 與於回呼內關閉', function() {
    this.timeout(60000)

    let got = null
    let list = SITES.flatMap(({ site }) => ['throw', 'close', 'closeThrow'].map((act) => [site, act]))

    before(async function() {
        got = await runChild('comorWsCallbackChild.mjs', [JSON.stringify(list)])
    })

    //rowOf, 該情形之結果
    function rowOf(site, act) {
        return got.rows[list.findIndex((v) => v[0] === site && v[1] === act)]
    }

    for (let { site, throwing, closing } of SITES) {
        let name = site.split(' ')[0]

        it(`回呼拋錯(${site}): 仍重連並可呼叫, 例外浮現且為同一個物件`, function() {
            let [events, values] = throwing
            assert.deepEqual(rowOf(site, 'throw'), {
                events,
                conns: 2,
                values,
                surfaced: events.filter((v) => v === name).map(() => 'uncaughtException'),
            })
        })

        it(`回呼內關閉(${site}): 其後不再有任何回呼與重連; 關閉後拋錯者亦同, 且例外浮現`, function() {
            let [events, values] = closing
            let row = { events, conns: 1, values, surfaced: [] }
            assert.deepEqual(rowOf(site, 'close'), row)
            assert.deepEqual(rowOf(site, 'closeThrow'), { ...row, surfaced: ['uncaughtException'] })
        })
    }

    it('除各回呼所拋出者外, 沒有其他未處理之例外', function() {
        assert.deepEqual(got.others, [])
    })

})
