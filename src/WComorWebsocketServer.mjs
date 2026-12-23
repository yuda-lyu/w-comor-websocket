import WebSocket, { WebSocketServer } from 'ws'
import keys from 'lodash-es/keys.js'
import get from 'lodash-es/get.js'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import getDiagBriefErr from 'wsemi/src/getDiagBriefErr.mjs'
import cvErr from 'wsemi/src/cvErr.mjs'
import j2o from 'wsemi/src/j2o.mjs'
import isobj from 'wsemi/src/isobj.mjs'
import isarr from 'wsemi/src/isarr.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import ispm from 'wsemi/src/ispm.mjs'


/**
 * 建立WebSocket伺服器
 *
 * 給定opt於建立時讀取一次且不寫回；未給(undefined與null)取各鍵預設，給了而非一般物件者拋錯。各鍵之處置: port、authenticate、filterFuncs給了而無效者拋錯(不取預設，避免靜默放行或改綁他埠)，其餘各鍵無效者取預設
 *
 * 使用者端傳來之訊息須為JSON物件，非物件者(如null、數字、字串、陣列)與無法解析者不處理；不合規之框、超過接收上限之訊息，僅該連線被關閉，伺服器與其他連線不受影響。函數名稱須為字串且同時為opt.funcs自有之函數與該token可用者；函數reject或拋錯時，以wsemi cvErr之結果{ err, name?, code? }與reject旗標回覆，使用者端之該次呼叫以該錯誤reject：err恆為非空字串(取不到訊息者為'unknown error'，函數值為'[Function]'而不輸出原始碼)，name與code只在被拒絕之值為錯誤(含他realm者)且有效時才有。函數回傳值無法傳輸(BigInt、循環參照、toJSON拋錯、函數、Symbol、toJSON回傳undefined者)時以{ err: 'can not serialize output' }與reject旗標回覆；回傳undefined者回覆不含output，使用者端以undefined落定。回覆之reject旗標只由本服務設定，不沿用請求所帶者
 *
 * 函數拒絕之值經cvErr遮蔽憑證(如網址之帳密、password=與token=後之值)且不附stack後才回覆，其餘訊息原樣轉出，函數自身之訊息由函數作者負責
 *
 * 伺服器端回覆之驗證失敗、找不到函數與輸出無法序列化之錯誤訊息為固定詞彙('can not authenticate token'、'can not find function'、'can not serialize output')，不含使用者端傳入之token與函數名稱，亦不含原生錯誤訊息
 *
 * 執行期失敗之回報：伺服器啟動失敗(埠被占用等)，以及opt.onClientChange拋錯或回傳之Promise被拒絕時，皆不拋出(不成為unhandled rejection、不使行程結束，亦不影響連線與請求)，改交opt.funLog(msg, { fn, reason })回報，未給函數則用console.warn；reason為'start'(啟動失敗)或'onClientChange'；msg為固定詞彙加錯誤之安全摘要，如'[w-comor-websocket WComorWebsocketServer] server start failed (Error EADDRINUSE)'，只含錯誤類別與代碼，不含錯誤訊息、stack與請求內容；啟動失敗後該伺服器不會服務，須由使用端依回報處理。建構時之同步錯誤(opt無效)仍以拋錯回應
 *
 * @param {Object} [opt={}] 輸入設定參數物件，未給(undefined與null)取各鍵預設，給了而非一般物件(陣列、函數、類別實例等)或無法讀取者於建構時拋錯invalid opt: must be a readable object
 * @param {Integer} [opt.port=8080] 輸入WebSocket伺服器所在port，須為1~65535之整數(字串型整數亦可)，未給取8080，給了而無效者(如0、70000、Infinity、'0x10'、1.5)拋錯而不取預設；不寫回opt
 * @param {Function} [opt.authenticate] 輸入使用者身份認證函數，供伺服器端驗證之用，函數會傳入使用者端連線之token參數(握手時為網址參數經decodeURIComponent解碼者，每則訊息為其帶之token)，回傳為Promise，resolve(true)為驗證通過，resolve(false)為驗證不通過；reject、拋錯與回傳非Promise者皆視為驗證不通過；未給(undefined與null)則不驗證(全部通過)，給了而非函數者於建構時拋錯invalid opt.authenticate: must be a function(訊息固定、不含傳入之值，不改為不驗證)
 * @param {Function} [opt.filterFuncs] 輸入依token過濾可用函數名稱之函數，傳入(token, funcs)，funcs為全部函數名稱之複本，回傳為Promise，resolve為該token可用之函數名稱陣列；每次呼叫皆依該呼叫之token計算，過濾結果只對該token有效，且呼叫函數時亦以該結果驗證；reject、拋錯或回傳非陣列時，該次呼叫以錯誤回覆；未給(undefined與null)則全部函數皆可用，給了而非函數者於建構時拋錯invalid opt.filterFuncs: must be a function(訊息固定、不含傳入之值，不改為全部可用)
 * @param {Object} [opt.funcs={}] 輸入伺服器端供使用者端呼叫之函數物件，各key為函數名稱(只取自有之key)，對應value為函數本體(非函數者略過)。各函數之輸入需為單一物件，而各函數回傳皆為Promise，可通過resolve與reject回傳結果，預設{}
 * @param {Function} [opt.onClientChange] 輸入使用者端連線數變更時之回呼函數，傳入(clients, opt)，clients為當下連線之複本陣列，其拋錯或回傳被拒絕之Promise時不影響連線與請求，改交funLog回報(reason為'onClientChange')
 * @param {Integer} [opt.maxMessageBytes=104857600] 輸入單則訊息之接收上限(位元組)，傳給ws之maxPayload，須為正整數，無效取預設104857600(與ws之預設相同)；超過者該連線被關閉(碼1009)
 * @param {Boolean} [opt.debug=false] 輸入是否於opt出現非預期輸入時輸出警告，須恰為true才生效，預設false
 * @param {Function} [opt.funLog] 輸入警告與執行期失敗之輸出函數，格式為(msg, { fn, reason, key })=>{}(執行期失敗之回報無key，見上)，其拋錯與回傳之rejection皆忽略，未給則用console.warn。opt無效之警告須opt.debug為true才輸出，執行期失敗之回報不受opt.debug影響
 * @example
 *
 * import WComorWebsocketServer from 'w-comor-websocket/dist/w-comor-websocket-server.umd.js'
 *
 * function random(min, max) {
 *     return Math.floor(Math.random() * max) + min
 * }
 *
 * let opt = {
 *     port: 8080,
 *     authenticate: function(token) {
 *         //使用token驗證使用者身份
 *         return new Promise(function(resolve, reject) {
 *             setTimeout(function() {
 *                 resolve(true)
 *             }, 1000)
 *         })
 *     },
 *     filterFuncs: function(token, funcs) {
 *         //使用token驗證使用者身份與過濾可用funcs
 *         return new Promise(function(resolve, reject) {
 *             funcs = funcs.filter(function(v) {
 *                 return v.indexOf('Hide') < 0
 *             })
 *             resolve(funcs)
 *         })
 *     },
 *     onClientChange: function(clients, opt) {
 *         console.log(`Server[port:${opt.port}] now clients: ${clients.length}`)
 *     },
 *     funcs: {
 *         'group.plus': function({ p1, p2 }) {
 *             return new Promise(function(resolve, reject) {
 *                 setTimeout(function() {
 *                     resolve(p1 * p2)
 *                 }, random(100, 3000))
 *             })
 *         },
 *         'group.div': function({ p1, p2 }) {
 *             return new Promise(function(resolve, reject) {
 *                 setTimeout(function() {
 *                     resolve(p1 / p2)
 *                 }, random(100, 3000))
 *             })
 *         },
 *         'add': function({ p1, p2 }) {
 *             return new Promise(function(resolve, reject) {
 *                 setTimeout(function() {
 *                     resolve(p1 + p2)
 *                 }, random(100, 3000))
 *             })
 *         },
 *         'addHide': function({ p1, p2 }) {
 *             return new Promise(function(resolve, reject) {
 *                 setTimeout(function() {
 *                     resolve(p1 + p2)
 *                 }, random(100, 3000))
 *             })
 *         },
 *         'minu': function({ p1, p2 }) {
 *             return new Promise(function(resolve, reject) {
 *                 setTimeout(function() {
 *                     resolve(p1 - p2)
 *                 }, random(100, 3000))
 *             })
 *         },
 *     },
 * }
 *
 * new WComorWebsocketServer(opt)
 *
 */
function WComorWebsocketServer(opt) {


    //tag, 警告與回報訊息之前綴
    let tag = 'w-comor-websocket WComorWebsocketServer'


    //rd, opt於建立時讀取一次, 不寫回呼叫端之opt; 未給(undefined、null, rd.opt為'absent')取各鍵預設, 給了而非一般物件或無法讀取者拋錯
    let rd = getOptReader(tag, opt)
    if (rd.opt === 'invalid' || rd.opt === 'unreadable') {
        throw new Error('invalid opt: must be a readable object')
    }


    //port, 給了而無效者拋錯, 不取預設
    let port = rd.strictInt('port', 8080, { use: 'port' }, 'an integer from 1 to 65535')


    //authenticate與filterFuncs, 與存取控制相關, 給了而無效者拋錯, 不靜默放行
    let fnAuth = rd.strict('authenticate', null, isfun, 'a function')
    let fnFilter = rd.strict('filterFuncs', null, isfun, 'a function')


    //onClientChange
    let fnClientChange = rd('onClientChange', null, isfun, 'a function', 'none')


    //maxMessageBytes, 單則訊息之接收上限
    let maxMessageBytes = rd.int('maxMessageBytes', 104857600, { min: 1 }, 'a positive integer')


    //fnLog, 回報執行期失敗之出口: opt.funLog為函數則交之, 否則console.warn(與opt.debug之警告同一出口, 但不以debug為條件)
    let fnLog = rd.read('funLog')


    //funcs, 全部可用函數名稱, 僅於此處賦值, 之後不再改動(各token可用之函數另由getAllowedFuncs依token取得); 只取opt.funcs自有且為函數之鍵
    let optFuncs = rd('funcs', null, isobj, 'an object', 'none')
    let funcs = []
    if (optFuncs !== null) {
        funcs = keys(optFuncs).filter(function(k) {
            return isfun(optFuncs[k])
        })
    }


    //getAllowedFuncs, 依token取得該token可用之函數名稱, 過濾結果只對該token有效, 傳入filterFuncs者為複本故其就地修改不影響共用之funcs
    async function getAllowedFuncs(token) {
        if (isfun(fnFilter)) {
            let r = await fnFilter(token, funcs.slice())
            if (!isarr(r)) {
                throw new Error('invalid filterFuncs result: must be an array')
            }
            return r.filter(function(v) {
                return funcs.includes(v)
            })
        }
        return funcs
    }


    //isOmitted, 回傳值經JSON序列化後會被省略(函數, Symbol, toJSON回傳undefined者): 回覆將缺output鍵, 使用者端以undefined落定而與函數回傳undefined分不出, 故改以序列化失敗回覆; 無法判定(序列化拋錯)者回false, 交send之序列化失敗處理
    function isOmitted(v) {
        try {
            let t = typeof v
            if (t === 'function' || t === 'symbol') {
                return true
            }
            if (v !== null && t === 'object' && isfun(v.toJSON)) {
                return JSON.stringify(v) === undefined
            }
        }
        catch (err) {
            //交send處理
        }
        return false
    }


    //report, 回報執行期失敗(伺服器啟動失敗、onClientChange失敗): 訊息只含固定詞彙與錯誤之安全摘要(類別與代碼, 不含錯誤訊息與stack), 交給opt.funLog(函數), 否則console.warn; 本函數永不拋錯, funLog之拋錯與回傳之rejection皆忽略
    function report(reason, what, err) {
        try {
            let msg = `[${tag}] ${what} failed ${getDiagBriefErr(err, { format: 'text' })}`
            if (isfun(fnLog)) {
                Promise.resolve(fnLog(msg, { fn: tag, reason })).catch(function() {})
            }
            else {
                console.warn(msg)
            }
        }
        catch (e) {
            //回報本身不得拋錯
        }
    }


    //authenticate, reject、拋錯與回傳非Promise皆視為驗證失敗, 不使請求永懸, 亦不使行程結束
    async function authenticate(token) {
        if (!isfun(fnAuth)) {
            return true
        }
        try {
            let r = fnAuth(token)
            if (!ispm(r)) {
                return false
            }
            return await r
        }
        catch (err) {
            return false
        }
    }


    //getTokenFromUrl, 取握手網址之token參數並解碼(使用者端以encodeURIComponent帶入); 字面之+視為+(不當成空白), 與舊版使用者端之未編碼token相容
    function getTokenFromUrl(reqUrl) {
        try {
            let q = new URL(reqUrl, 'http://localhost').search.replace(/\+/g, '%2B')
            let t = new URLSearchParams(q).get('token')
            return t === null ? '' : t
        }
        catch (err) {
            return ''
        }
    }


    //serverSettings
    let serverSettings = {
        port,
        maxPayload: maxMessageBytes,
        verifyClient: function(info, done) {

            //token
            let token = getTokenFromUrl(get(info, 'req.url'))

            //vd, authenticate永不拒絕
            authenticate(token)
                .then(function(vd) {

                    //callback
                    done(Boolean(vd))

                })

        },
        perMessageDeflate: {
            zlibDeflateOptions: {
                // See zlib defaults.
                chunkSize: 1024,
                memLevel: 7,
                level: 3
            },
            zlibInflateOptions: {
                chunkSize: 10 * 1024
            },
            // Other options settable:
            clientNoContextTakeover: true, // Defaults to negotiated value.
            serverNoContextTakeover: true, // Defaults to negotiated value.
            serverMaxWindowBits: 10, // Defaults to negotiated value.
            // Below options specified as default values.
            concurrencyLimit: 10, // Limits zlib concurrency for perf.
            threshold: 1024 // Size (in bytes) below which messages
            // should not be compressed if context takeover is disabled.
        },
    }


    //wss
    let wss = new WebSocketServer(serverSettings)


    //error, 伺服器自身之錯誤(埠被占用等)交report回報, 不成為未處理之error事件(Node預設會結束行程)
    wss.on('error', function(err) {
        report('start', 'server start', err)
    })


    //listening
    wss.on('listening', function() {
        console.log(`Server running at: ws://localhost:${port}`)
    })


    //connection
    let clients = []


    //changeClients, 通知opt.onClientChange: 其為使用端函數, 拋錯或回傳之rejection不得影響連線與請求(也不得成為未處理rejection, 亦不得使其後之訊息監聽未註冊), 失敗交report回報
    function changeClients() {
        if (isfun(fnClientChange)) {
            try {
                Promise.resolve(fnClientChange(clients.slice(), opt)).catch(function(err) {
                    report('onClientChange', 'onClientChange', err)
                })
            }
            catch (err) {
                report('onClientChange', 'onClientChange', err)
            }
        }
    }


    wss.on('connection', function(wsc, req) {
        //console.log('connection', wsc)
        //console.log('connection', req.connection.remoteAddress)


        //error, 該連線之錯誤(不合規之框、超過接收上限等)由ws自行關閉該連線, 須先掛上監聽否則成為未捕捉之例外而使行程結束
        wsc.on('error', function() {})


        //push
        clients.push(wsc)
        changeClients()


        //send, 輸出無法序列化(如BigInt、循環參照)時改回傳拒絕, 避免使用者端永遠等不到回覆; 本函數永不拋錯
        function send(data) {

            //payload
            let payload = ''
            try {
                payload = JSON.stringify(data)
            }
            catch (err) {
                try {
                    payload = JSON.stringify({
                        _id: data['_id'],
                        output: { err: 'can not serialize output' },
                        reject: true,
                    })
                }
                catch (e) {

                    //請求之_id本身無法再序列化(如極深之巢狀結構, JSON.parse可解析而JSON.stringify拋RangeError), 回覆不帶_id, 不使send拋錯而使行程結束
                    payload = JSON.stringify({
                        output: { err: 'can not serialize output' },
                        reject: true,
                    })
                }
            }

            //send
            if (wsc.readyState === WebSocket.OPEN) {
                try {
                    wsc.send(payload, function(err) {
                        if (err) {
                            console.log(`Server: send output error: ${err}`)
                        }
                    })
                }
                catch (err) {
                    console.log(`Server: send output catch: ${err}`)
                }
            }

        }


        //execFunction
        async function execFunction(data) {
            //console.log(`Server[port:${port}]: `, data)

            //token
            let token = get(data, 'token', '')

            //func
            let func = get(data, 'func', '')

            //input
            let input = get(data, 'input')

            //delete reject, 回覆之reject旗標只由本服務設定, 不沿用請求所帶者
            delete data['reject']

            //vd
            let vd = await authenticate(token)

            //check
            if (vd) {

                //try, 取得可用函數與執行函數時之拒絕或拋錯, 以reject旗標回覆, 使用者端之呼叫以該錯誤reject, 不使其永遠等不到回覆
                try {

                    //allowed, 該token可用之函數, 不影響其他token
                    let allowed = await getAllowedFuncs(token)

                    //getFuncs
                    if (func === 'getFuncs') {

                        //add output
                        data['output'] = { sys: 'sys', funcs: allowed }

                    }
                    //call, 須同時為opt.funcs自有之函數名稱且為該token可用者
                    else if (isestr(func) && funcs.includes(func) && allowed.includes(func) && isfun(optFuncs[func])) {

                        //call func in opt.funcs
                        let output = await optFuncs[func](input)

                        //add output, 回傳undefined時回覆不含output(JSON會丟掉undefined), 使用者端以undefined落定; 函數、Symbol等同樣會被省略, 改以序列化失敗回覆
                        if (isOmitted(output)) {
                            data['output'] = { err: 'can not serialize output' }
                            data['reject'] = true
                        }
                        else {
                            data['output'] = output
                        }

                    }
                    else {

                        //add output
                        data['output'] = { err: 'can not find function' }

                    }

                }
                catch (err) {

                    //add output
                    data['output'] = cvErr(err)
                    data['reject'] = true

                }

            }
            else {

                //add output
                data['output'] = { err: 'can not authenticate token' }

            }

            //delete input, 因input可能很大故回傳數據不包含原input
            delete data['input']

            //send
            send(data)

        }


        //message
        wsc.on('message', function(message) {
            // console.log('received: %s', message)

            //data, 請求須為JSON物件, 無法解析與非物件者不處理
            let data = null
            try {

                //ws伺服器端改收到utf8的buffer, 得轉換成字串才能j2o
                let r = j2o(Buffer.from(message).toString('utf8'), { returnWithStateAndMsg: true })
                if (r.state === 'success' && isobj(r.msg)) {
                    data = r.msg
                }

            }
            catch (err) {
                data = null
            }
            if (data === null) {
                return
            }

            //execFunction
            execFunction(data)

        })


        //close
        wsc.on('close', function() {

            //刪除ws
            clients = clients.filter(function(wst) {
                return wst !== wsc
            })
            changeClients()

        })


    })


}


export default WComorWebsocketServer
