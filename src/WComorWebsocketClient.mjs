import WSC from 'w-websocket-client/src/WWebsocketClient.mjs'
import get from 'lodash-es/get.js'
import set from 'lodash-es/set.js'
import genPm from 'wsemi/src/genPm.mjs'
import genID from 'wsemi/src/genID.mjs'
import Evem from 'wsemi/src/evem.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import j2o from 'wsemi/src/j2o.mjs'
import isWindow from 'wsemi/src/isWindow.mjs'
import isarr from 'wsemi/src/isarr.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isestr from 'wsemi/src/isestr.mjs'


//isEncodable, 須為可經encodeURIComponent編碼之非空字串(含孤立之代理碼元者無法編碼, 會拋URIError)
function isEncodable(v) {
    if (!isestr(v)) {
        return false
    }
    try {
        encodeURIComponent(v)
        return true
    }
    catch (err) {
        return false
    }
}


//textOf, 取得並轉為字串, 取值或轉換拋錯(如存取器拋錯、自帶非函數之toString之物件)時回空字串, 不使呼叫端之落定流程中斷
function textOf(fn) {
    try {
        return String(fn())
    }
    catch (err) {
        return ''
    }
}


/**
 * 建立WebSocket使用者(Node.js與Browser)端物件
 *
 * 給定opt於建立時讀取一次且不寫回(opt為一般物件，除token外各鍵無效者取預設)；opt.url與opt.token給了即用於連線握手與每則訊息，兩者一致，未給才取預設。opt.token為安全相關之鍵，給了而無效(非字串、空字串、含孤立代理碼元者)時，建構所回傳之Promise以Error('invalid opt.token: must be a non-empty well-formed string')reject(訊息為固定詞彙不含傳入之值，不另加code)，此時不建立任何連線、不起重連計時器；opt本身非一般物件(陣列、函數、類別實例等)時同樣以Error('invalid opt: must be a readable object')reject。首次建構時下層無法建立連線(opt.url無法解析、含片段、為相對網址或ws與wss以外之協定；此類設定錯誤重試不會自癒)時，同樣以Error('invalid opt.url: can not create a connection')reject(不回顯網址、不另加code)，此時不建立連線、不起重連計時器、不通知reconn；連線被拒、DNS失敗、握手被拒等於連線過程失敗者不在此列，仍每次失敗重連一次。呼叫伺服器端函數之Promise於下列情形reject，錯誤物件之code供程式判斷:
 * 'W_COMOR_INVALID_INPUT': 輸入無法序列化(如BigInt、循環參照)，或送出時拋錯，不送出；
 * 'W_COMOR_DISCONNECTED': 已送出而等待回覆時連線中斷或送出失敗；或呼叫當下尚未連線(含中斷後重連期間，不排隊、不於重連後重送)；
 * 'W_COMOR_REMOTE_ERROR': 伺服器端函數reject或拋錯，錯誤訊息為伺服器端回傳之err，伺服器端之錯誤名稱與code分別為remoteName與remoteCode。
 * 伺服器端之回覆只要帶該次呼叫之_id即落定，output為0、false、''、null者原樣resolve，無output者(函數回傳undefined)resolve為undefined。連線中斷後每隔1秒自動重連。
 *
 * @param {Object} opt 輸入設定參數物件
 * @param {String} [opt.url='ws://localhost:8080'] 輸入WebSocket伺服器ws網址，須為非空字串(無效取預設)，可含路徑與既有查詢(既有之token參數會被下層w-websocket-client取代)，不得含片段(#之後有內容者，如#frag)，亦須為ws或wss之絕對網址；下層無法以此建立連線者，建構所回傳之Promise以固定訊息reject，不重連，預設為'ws://localhost:8080'
 * @param {String} [opt.token='*'] 輸入使用者認證用token，須為可經encodeURIComponent編碼之非空字串(含孤立之代理碼元者無法編碼)，未給(undefined、null)取預設'*'，給了而無效則建構所回傳之Promise reject；原值交由下層編碼後放入握手網址之token參數(本套件不自行編碼，以免雙重編碼)，每則訊息帶同一原值
 * @param {Function} opt.open 輸入監聽open函數
 * @param {Function} opt.close 輸入監聽close函數
 * @param {Function} opt.error 輸入監聽error函數
 * @param {Function} opt.reconn 輸入監聽reconn函數
 * @param {Boolean} [opt.debug=false] 輸入是否於opt出現非預期輸入時輸出警告，須恰為true才生效，預設false
 * @param {Function} [opt.funLog] 輸入警告輸出函數，格式為(msg, { fn, reason, key })=>{}，未給則用console.warn
 * @returns {Promise} 回傳Promise，resolve為映射伺服器端可用函數之物件，各函數輸入皆為單一物件，各函數回傳皆為Promise，用resolve與reject處理回傳結果；opt.token、opt無效或首次建構時網址無法建立連線時以Error reject(見上)
 * @example
 *
 * import WComorWebsocketClient from 'w-comor-websocket/dist/w-comor-websocket-client.umd.js'
 *
 * //opt
 * let opt = {
 *     url: 'ws://localhost:8080',
 *     token: '*',
 *     open: function() {
 *         console.log('client nodejs: open')
 *     },
 *     close: function() {
 *         console.log('client nodejs: close')
 *     },
 *     error: function(err) {
 *         console.log('client nodejs: error:', err)
 *     },
 *     reconn: function() {
 *         console.log('client nodejs: reconn')
 *     },
 * }
 *
 * //WComorWebsocketClient
 * new WComorWebsocketClient(opt)
 *     .then(function(wo) {
 *         console.log('client: funcs: ', wo)
 *
 *         function core(ps) {
 *             wo.group.plus(ps)
 *                 .then(function(r) {
 *                     console.log('client: plus(' + JSON.stringify(ps) + ')=' + r)
 *                 })
 *                 .catch(function(err) {
 *                     console.log('client: plus: catch: ', err)
 *                 })
 *             wo.group.div(ps)
 *                 .then(function(r) {
 *                     console.log('client: div(' + JSON.stringify(ps) + ')=' + r)
 *                 })
 *                 .catch(function(err) {
 *                     console.log('client: div: catch: ', err)
 *                 })
 *             wo.add(ps)
 *                 .then(function(r) {
 *                     console.log(`client: add(${JSON.stringify(ps)})=${r}`)
 *                 })
 *                 .catch(function(err) {
 *                     console.log('client: add: catch: ', err)
 *                 })
 *             wo.minu(ps)
 *                 .then(function(r) {
 *                     console.log(`client: minu(${JSON.stringify(ps)})=${r}`)
 *                 })
 *                 .catch(function(err) {
 *                     console.log('client: minu: catch: ', err)
 *                 })
 *         }
 *
 *         let i = 100
 *         setInterval(function() {
 *             i += 1
 *             core({
 *                 p1: i,
 *                 p2: 10,
 *             })
 *         }, 1000)
 *
 *     })
 *     .catch(function(err) {
 *         console.log('client: catch', err)
 *     })
 *
 */
function WComorWebsocketClient(opt) {
    let pm = genPm()
    let wsc = null //WebSocket
    let wo = {} //回傳操作物件
    let pendings = new Map() //已送出而等待回覆之呼叫, key為呼叫_id, value為{ reject }


    //ev
    let ev = new Evem()


    //env
    let env = isWindow() ? 'browser' : 'nodejs'
    // console.log('env', env)


    //rd, opt於建立時讀取一次, 不寫回呼叫端之opt
    let rd = getOptReader('w-comor-websocket WComorWebsocketClient', opt)


    //token, 安全相關(識別使用者)之鍵以rd.strict先讀: 未給(undefined、null)取預設'*', 給了而無效(含opt本身非一般物件)則以rd.strict所拋之錯誤(訊息為固定詞彙不含傳入之值)reject建構所回傳之Promise, 並於此結束(不讀其餘之鍵、不建立連線、不起重連計時器)
    let token = '*'
    try {
        token = rd.strict('token', '*', isEncodable, 'a non-empty well-formed string')
    }
    catch (err) {
        pm.reject(err)
        return pm
    }


    //其餘之鍵無效者取預設
    let url = rd('url', 'ws://localhost:8080', isestr, 'a non-empty string', 'ws://localhost:8080')
    let fOpen = rd('open', null, isfun, 'a function', 'none')
    let fClose = rd('close', null, isfun, 'a function', 'none')
    let fError = rd('error', null, isfun, 'a function', 'none')
    let fReconn = rd('reconn', null, isfun, 'a function', 'none')


    //genErr, 產生可辨識之錯誤, code供程式判斷
    function genErr(code, message) {
        let err = new Error(message)
        err.code = code
        return err
    }


    //failPendings, 使等待回覆之呼叫失敗並清除其登記與監聽器
    function failPendings(code, message) {
        pendings.forEach(function(p, _id) {
            pendings.delete(_id)
            ev.removeAllListeners(_id)
            p.reject(genErr(code, message))
        })
    }


    //execFunction
    function execFunction(func, input = null) {
        let pmm = genPm()

        //check, 尚未連線(含中斷後重連期間)立即失敗, 不排隊亦不於重連後重送
        if (wsc === null || wsc.readyState !== wsc.OPEN) {
            pmm.reject(genErr('W_COMOR_DISCONNECTED', `client is disconnected, can not call: ${func}`))
            return pmm
        }

        //_id
        let _id = genID()

        //msg
        let msg = {
            token,
            _id,
            func,
            input,
        }

        //payload, input無法序列化(如BigInt、循環參照)時不送出並以INVALID_INPUT拒絕
        let payload = ''
        try {
            payload = JSON.stringify(msg)
        }
        catch (err) {
            pmm.reject(genErr('W_COMOR_INVALID_INPUT', `can not send: ${func}, ${textOf(() => get(err, 'message', ''))}`))
            return pmm
        }

        //pendings, 連線中斷時使其失敗
        pendings.set(_id, { reject: pmm.reject })

        //等待結果回傳
        ev.on(_id, function (r) {

            //delete
            pendings.delete(_id)

            //removeAllListeners
            ev.removeAllListeners(_id)

            //reject, 伺服器端函數拒絕或拋錯時以該錯誤reject
            if (r.reject) {
                let err = genErr('W_COMOR_REMOTE_ERROR', textOf(() => get(r, 'output.err', '')))
                if (get(r, 'output.name') !== undefined) {
                    err.remoteName = r.output.name
                }
                if (get(r, 'output.code') !== undefined) {
                    err.remoteCode = r.output.code
                }
                pmm.reject(err)
                return
            }

            //resolve
            pmm.resolve(r.output)

        })

        //send, 送出失敗(含非同步回報之錯誤)則結束此次呼叫
        try {
            wsc.send(payload, function(err) {
                if (err) {
                    if (pendings.has(_id)) {
                        pendings.delete(_id)
                        ev.removeAllListeners(_id)
                        pmm.reject(genErr('W_COMOR_DISCONNECTED', 'connection is closed before getting the reply'))
                    }
                    if (isfun(fError)) {
                        fError(err)
                    }
                }
            })
        }
        catch (err) {
            pendings.delete(_id)
            ev.removeAllListeners(_id)
            pmm.reject(genErr('W_COMOR_INVALID_INPUT', `can not send: ${func}, ${textOf(() => get(err, 'message', ''))}`))
        }

        return pmm
    }


    //onOpen
    function onOpen() {
        if (isfun(fOpen)) {
            fOpen()
        }

        //getFuncs, 失敗時通知error, 不成為未處理之rejection
        execFunction('getFuncs', null)
            .catch(function(err) {

                //連線中斷已由close事件通知, 不重複回報
                if (get(err, 'code') === 'W_COMOR_DISCONNECTED') {
                    return
                }

                if (isfun(fError)) {
                    fError(err)
                }
            })

    }


    //onMessage
    function onMessage(message) {
        // console.log('onMessage message', message)

        if (env === 'browser') {
            //瀏覽器端會自動轉string
        }
        else { //nodejs

            //message
            message = Buffer.from(message).toString('utf8')

        }

        //data
        let data = j2o(message)

        //get sys funcs
        if (get(data, 'output.sys') === 'sys' && isarr(get(data, 'output.funcs'))) {

            //funcs
            let funcs = data['output']['funcs']

            //clear wo
            wo = {}

            //bind funcs
            for (let i = 0; i < funcs.length; i++) {

                //func
                let func = funcs[i]

                //check, 函數名稱須為字串
                if (!isestr(func)) {
                    continue
                }

                //add func, 路徑彼此衝突(如a[0]之後a.length)時綁定會拋錯, 略過該名稱, 不使其餘函數與主Promise之落定中斷
                let f = function(input) {
                    return execFunction(func, input)
                }
                try {
                    set(wo, func, f)
                }
                catch (err) {
                    //略過該名稱, 其餘照常綁定
                }

            }

            //resolve
            pm.resolve(wo)

        }

        //get result, 以回覆是否帶該次呼叫之_id判定(output可能為0, false, ''或null, 函數回傳undefined時回覆不含output)
        let _id = get(data, '_id')
        if (isestr(_id)) {

            //reject, 伺服器端函數拒絕或拋錯
            let reject = get(data, 'reject') === true

            //emit
            ev.emit(_id, { output: get(data, 'output'), reject })

        }

    }


    //onClose, 連線中斷後已送出之呼叫不會再有回覆, 使其失敗, 並於1秒後重連
    function onClose() {
        failPendings('W_COMOR_DISCONNECTED', 'connection is closed before getting the reply')
        if (isfun(fClose)) {
            fClose()
        }
        reconn()
    }


    //onError, 只通知error回呼, 不重連: 下層w-websocket-client於error之後不再強制close(), 由ws與瀏覽器於連線失敗或中斷之各路徑自行觸發close(error之後恰一次), 重連只掛在onClose(onError亦重連則一次失敗會重連兩次)
    function onError(err) {
        if (isfun(fError)) {
            fError(err)
        }
    }


    //onCreateFail, 下層無法建立連線(回傳error物件或建構拋錯): url與token於建構時讀一次, 此類為設定錯誤, 重試不會自癒; 首次建構(首次呼叫core)即遇者, 建構所回傳之Promise以固定訊息(不回顯網址與下層之錯誤, 不加code)reject並停止(不起計時器、不通知reconn); 其後之重連中再遇者(url不變, 實際上不會發生)維持重連. 連線被拒、DNS失敗、握手被拒等走error與close事件者不在此列(仍每次失敗重連一次)
    function onCreateFail(first) {
        wsc = null
        if (first) {
            pm.reject(new Error('invalid opt.url: can not create a connection'))
            return null
        }
        reconn()
        return null
    }


    let started = false //core是否已被呼叫過(判定首次建構)


    function core() {

        //first, 是否為首次建構
        let first = !started
        started = true

        //optt, 網址傳token參數作為識別使用者, 網址之組裝與token之編碼由下層負責(保留url之路徑與既有查詢, 取代既有之token參數, 以encodeURIComponent編碼), 本層傳原token而不自行編碼(否則雙重編碼); 每則訊息之token亦為同一原值
        let optt = {
            url,
            token,
            open: onOpen,
            close: onClose,
            message: onMessage,
            error: onError,
        }

        //WebSocket
        try {
            wsc = new WSC(optt)
        }
        catch (err) {
            return onCreateFail(first)
        }

        //check
        if (get(wsc, 'error')) {
            return onCreateFail(first)
        }

    }


    function reconn() {
        setTimeout(function() {
            if (isfun(fReconn)) {
                fReconn()
            }
            core()
        }, 1000)
    }


    //core
    core()


    return pm
}


export default WComorWebsocketClient
