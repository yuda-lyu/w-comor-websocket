import WSC from 'w-websocket-client/src/WWebsocketClient.mjs'
import attempt from 'lodash-es/attempt.js'
import get from 'lodash-es/get.js'
import has from 'lodash-es/has.js'
import isEqual from 'lodash-es/isEqual.js'
import isObject from 'lodash-es/isObject.js'
import some from 'lodash-es/some.js'
import sortBy from 'lodash-es/sortBy.js'
import toPath from 'lodash-es/toPath.js'
import genPm from 'wsemi/src/genPm.mjs'
import genErr from 'wsemi/src/genErr.mjs'
import genID from 'wsemi/src/genID.mjs'
import Evem from 'wsemi/src/evem.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import getErrorMessage from 'wsemi/src/getErrorMessage.mjs'
import chkOrmStr from 'wsemi/src/chkOrmStr.mjs'
import j2o from 'wsemi/src/j2o.mjs'
import isarr from 'wsemi/src/isarr.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import genClose from './util/genClose.mjs'
import packField from './util/packField.mjs'


//keysOpt, 全部選項名, opt.debug為true時其餘之鍵另行提示
let keysOpt = ['url', 'token', 'open', 'close', 'error', 'reconn', 'maxMessageBytes', 'debug', 'funLog']


//CLOSE_WAIT_MS, 關閉使用端時等待連線完成關閉之時限(毫秒), 逾時強制中斷
let CLOSE_WAIT_MS = 2000


//isEncodable, 須為可經encodeURIComponent編碼之非空字串(不含孤立之代理碼元)
function isEncodable(v) {
    //chkOrmStr之函數名帶Orm, 實為通用之字串良構檢核(良構者回null); NUL可編碼, 故不檢
    return isestr(v) && chkOrmStr(v, { nul: false }) === null
}


//ERR_URL, 網址無法使用之固定訊息(不含傳入之值與原生錯誤之文字)
let ERR_URL = 'invalid opt.url: can not create a connection'


//RE_HOST, 解析後之主機須為英數、-、_、.(其他語文之名稱已轉為xn--形式), 或方括號內之IPv6位址
let RE_HOST = /^(?:[a-z0-9._-]+|\[[0-9a-f:]+\])$/


//RE_WS, 網址須以ws://或wss://起首(不分大小寫), 其後即為主機
//協定須列舉: 下層於Node.js與瀏覽器收受之協定不同(ws+unix於Node.js改連本機socket而不看主機, http與https視環境而定), 故只收本套件支援之兩種
//斜線須恰為兩個: URL之解析不計較斜線數, 沒有主機之ws:///api會把api當成主機
let RE_WS = /^wss?:\/\/[^/\\]/i


//readUrl, 讀取網址, 回傳由解析結果重新組出之網址, 不可用者回傳null
//下層只收此網址而不收原字串, 使檢查者與連線者為同一處
function readUrl(v) {
    let s = v.trim()

    //check, 去頭尾空白後任何一處含空白、控制字元或看不見之格式字元(如U+200B、U+00AD)者不收: 網址之解析會默默移除其中之定位、換行與主機內之格式字元, 所連者即為另一個名稱, 故須先判定
    if (/[\s\p{Cc}\p{Cf}]/u.test(s)) {
        return null
    }

    //check, 協定與斜線
    if (!RE_WS.test(s)) {
        return null
    }

    let u = null
    try {
        u = new URL(s)
    }
    catch (err) {
        return null
    }

    //check, 名稱總長與各段之上限為DNS所定
    let host = u.hostname
    if (!RE_HOST.test(host) || host.length > 253 || host.split('.').some((s) => s.length > 63)) {
        return null
    }

    //check, 埠0不能連線
    if (u.port === '0') {
        return null
    }

    //hash, 只有尾端一個#者沒有片段, 去掉該#(瀏覽器不收帶#之網址); 片段有內容者照舊交下層, 由下層回報無法建立連線
    if (u.hash === '') {
        u.hash = ''
    }

    return u.href
}


//bindFuncs, 由函數名單建立操作物件, genFunc(name)須回傳呼叫該名稱之函數; 結果與名單次序無關, 無法綁定之名稱略過, 不拋錯
//同族套件用同一份, 故只用lodash-es與傳入之genFunc
function bindFuncs(funcs, genFunc) {
    let wo = {}

    //items, 名稱依lodash之路徑規則解讀(a.b與a["b"]為同一處), 其後一律以路徑判斷; 不是字串者不取, 空字串與過長而使toPath拋錯者(attempt回傳Error)沒有任何一段, 於下方不會綁定
    let items = funcs
        .filter((name) => typeof name === 'string')
        .map((name) => ({ name, path: attempt(toPath, name) }))

    //sortBy, 段數少者先, 使上層名稱(如user)先於其下層(如user.group)綁定, 兩者皆可呼叫; 其後依名稱長度與名稱, 使同一處有多種寫法時取用固定者
    items = sortBy(items, ['path.length', 'name.length', 'name'])

    items.forEach(function({ name, path }) {

        //check, 整條路徑只有then或toJSON一段者不綁定, then.x與a.then等多段者不受限: 操作物件由Promise交出, 有名為then之函數者會被當成thenable, 使建構永不落定且該函數被自動呼叫; 有名為toJSON之函數者, 對操作物件執行JSON.stringify即送出一次呼叫
        if (isEqual(path, ['then']) || isEqual(path, ['toJSON'])) {
            return
        }

        //check, 任一段為不可用之名稱(同lodash之set)者整個略過; 須於建立任何一層之前判定, 否則留下空的上層
        if (some(path, (key) => ['__proto__', 'constructor', 'prototype'].includes(key))) {
            return
        }

        //o, 沿路徑逐段往下, 只走自有屬性, 故各段恆為本函數所建立之物件或已綁定之函數
        let o = wo
        for (let i = 0; i < path.length; i++) {
            let key = path[i]

            //check, 上一段為函數本身之屬性(如user.name)則無法再往下; 其時各層皆為原有, 尚未建立任何一層
            if (!isObject(o)) {
                return
            }

            //已有自有屬性者保留, 沒有者於此建立: 最後一段為函數, 其餘為普通物件(下一段為數字者亦同, 不建立陣列); 用defineProperty則同名之繼承屬性為唯讀或存取器時仍可建立
            if (!has(o, [key])) {
                let value = i === path.length - 1 ? genFunc(name) : {}
                Object.defineProperty(o, key, { value, writable: true, enumerable: true, configurable: true })
            }

            o = o[key]
        }

    })

    return wo
}


//callUser, 呼叫使用者之回呼: 拋錯者於下一輪事件迴圈原樣拋出(Node.js預設仍結束行程), 不打斷本套件之重連、取名單與各呼叫之落定
function callUser(fn, ...args) {
    if (!isfun(fn)) {
        return
    }
    try {
        fn(...args)
    }
    catch (err) {
        setTimeout(() => {
            throw err
        }, 0)
    }
}


/**
 * 建立WebSocket使用者(Node.js與Browser)端物件
 *
 * 給定opt於建立時讀取一次且不寫回；opt.url與opt.token給了即用於連線握手與每則訊息，兩者一致，未給(undefined與null)才取預設，其餘各鍵無效者取預設。下列情形建構所回傳之Promise以Error reject(訊息為固定詞彙不含傳入之值，不另加code)，此時不讀其餘之鍵、不建立任何連線、不起重連計時器、不呼叫任何回呼；opt.debug與opt.funLog為診斷設定，先於兩者讀取(debug為true時並先就未宣告之鍵輸出警告)，不在此限:
 * 'invalid opt: must be a readable object': opt本身非一般物件(陣列、函數、類別實例等)；
 * 'invalid opt.token: must be a non-empty well-formed string': opt.token給了而無效(非字串、空字串、含孤立代理碼元者)；
 * 'invalid opt.url: must be a non-empty string': opt.url給了而無效(非字串、空字串)；
 * 'invalid opt.url: can not create a connection': opt.url無法使用(無法解析、去頭尾空白後仍含空白、控制字元或格式字元、為相對網址、ws與wss以外之協定、協定後之斜線不是兩個、主機不是一個可用之名稱或位址、埠為0；見opt.url之說明)，或首次建構時下層無法建立連線(如opt.url含片段)；此類設定錯誤重試不會自癒。
 * 連線被拒、DNS失敗、握手被拒等於連線過程失敗者不在此列，仍每次失敗重連一次，每次通知opt.error一次。
 *
 * 呼叫伺服器端函數之Promise於下列情形reject，錯誤物件之code供程式判斷:
 * 'W_COMOR_INVALID_INPUT': 不送出。輸入無法傳輸，訊息為'can not serialize input': 無法序列化(如BigInt、循環參照)，或序列化後消失(函數、Symbol、toJSON回傳undefined者；undefined與未給者以null送出，不在此列)；或送出時拋錯，訊息為'can not send: <函數名稱>'；
 * 'W_COMOR_DISCONNECTED': 已送出而等待回覆時連線中斷或送出失敗；或呼叫當下尚未連線(含中斷後重連期間，不排隊、不於重連後重送)；
 * 'W_COMOR_REMOTE_ERROR': 伺服器端之函數沒有正常完成，錯誤訊息為伺服器端回傳之err(取不到文字者為'unknown error')：驗證不通過('can not authenticate token')、找不到函數或該token不可用('can not find function')、取得函數名單失敗('can not filter functions')、回傳值無法傳輸('can not serialize output')，以及函數自身拋錯或reject(其訊息，錯誤名稱與code分別為remoteName與remoteCode，有才有)；
 * 'W_COMOR_CLOSED': 已呼叫close，含關閉時正在等待回覆者，以及於輸入序列化時由其toJSON或存取器呼叫close者。
 * 是否失敗只看回覆之reject旗標，函數正常回傳之{ err: … }照常resolve。伺服器端之回覆只要帶該次呼叫之_id即落定，output為0、false、''、null者原樣resolve，無output者(函數回傳undefined)resolve為undefined。連線中斷後每隔1秒自動重連，直到呼叫close，沒有不再重連之情形，故建構所回傳之Promise於取得函數名單之前不落定。
 *
 * 每次連線後以函數名稱getFuncs向伺服器端取得函數名單，只採該次呼叫之回覆，其output須為{ sys: 'sys', funcs: 陣列 }(自寫伺服器端者亦須如此)。取得失敗(驗證不通過、伺服器端過濾失敗、回覆不是名單)時，每條連線通知opt.error一次，建構所回傳之Promise不落定；連線仍在時不自行重新要求，待該連線中斷而重連後才再取一次。失敗之原因只經opt.error通知，沒有可用之opt.error(未給或非函數)者，opt.debug為true時輸出一次固定訊息之警告(每個行程一次，不含原因)，未給opt.error又未開opt.debug者看不出原因；尚未取得過名單時之連線失敗(含握手被拒)亦依此警告，已取得後之重連失敗只通知opt.error。
 *
 * opt.open、opt.close、opt.error、opt.reconn拋錯者，其例外於下一輪事件迴圈原樣拋出(Node.js預設結束行程，瀏覽器為頁面未捕捉之錯誤)，不影響重連、取得函數名單與各呼叫之落定。
 *
 * 函數名單內不是非空字串者略過。名稱以路徑解讀(同lodash之toPath)，各層皆為一般物件('a.0'之a亦同，不是陣列)，'a.b'與'a["b"]'等同指一處者只提供其一；一個名稱可為另一名稱之前段(如user與user.group)，兩者皆可呼叫，結果與名單之次序無關。下列名稱略過而不提供，其餘照常可用，皆不通知opt.error：下層名稱與函數本身之屬性同名者(如有user時之user.name、user.length)，任一段為__proto__、constructor或prototype者(整個略過，不留下空的上層)，以及路徑只有then或toJSON一段者(操作物件由Promise交出，含名為then之函數者會被當成Promise；含名為toJSON之函數者，以JSON.stringify處理該物件即送出一次呼叫；'then.x'、'a.then'與'a.toJSON'照常)。
 *
 * @param {Object} opt 輸入設定參數物件
 * @param {String} [opt.url='ws://localhost:8080'] 輸入WebSocket伺服器ws網址，須為非空字串，未給(undefined、null)取預設，給了而無效則建構所回傳之Promise reject(不改連預設網址)，須為以ws://或wss://起首(不分大小寫，斜線恰為兩個)之絕對網址，主機須為一個名稱或位址：解析後(其他語文之名稱轉為xn--形式)只含英數、-、_、.，或為方括號內之IPv6位址(如'ws://[::1]:8080')，總長不逾253、各段不逾63，故範本字串忘了代入(如'ws://${host}:8080')、以逗號列多個主機者皆不可；埠不可為0；可含路徑與既有查詢(既有之token參數會被下層w-websocket-client取代)，不得含片段(#之後有內容者，如#frag；只有尾端一個#者視為沒有片段)；去頭尾空白後任何一處不可含空白、控制字元或格式字元(如零寬空格)，須以百分比編碼；編碼後之網址與token連同標頭逾16 KB者由伺服器端之Node.js以431拒絕而連不上，經opt.error通知。不符者或下層無法以此建立連線者，建構所回傳之Promise以固定訊息reject，不重連，預設為'ws://localhost:8080'
 * @param {String} [opt.token='*'] 輸入使用者認證用token，須為可經encodeURIComponent編碼之非空字串(含孤立之代理碼元者無法編碼)，未給(undefined、null)取預設'*'，給了而無效則建構所回傳之Promise reject；原值交由下層編碼後放入握手網址之token參數(本套件不自行編碼，以免雙重編碼)，每則訊息帶同一原值
 * @param {Function} [opt.open] 輸入監聽open函數
 * @param {Function} [opt.close] 輸入監聽close函數
 * @param {Function} [opt.error] 輸入監聽error函數
 * @param {Function} [opt.reconn] 輸入監聽reconn函數
 * @param {Integer} [opt.maxMessageBytes=104857600] 輸入單則訊息(伺服器端之回覆)之接收上限(位元組)，壓縮前與壓縮後之大小皆不得超過，傳給ws之maxPayload，須為1~2147483647之整數(字串型整數亦可)，未給或給了而無效者取預設104857600(與ws之預設相同)；超過者該連線被關閉，經opt.error通知，等待回覆中之呼叫皆以W_COMOR_DISCONNECTED失敗，其後照常重連。只在Node.js有作用，瀏覽器之WebSocket沒有此設定，給了即忽略
 * @param {Boolean} [opt.debug=false] 輸入是否輸出警告: opt出現非預期輸入(含未宣告之鍵；debug、funLog兩鍵本身無效者除外，取預設而不警告)，與沒有可用之opt.error而取得函數名單失敗(含尚未取得時之連線失敗)，每個行程對同一選項各一次，須恰為true才生效，預設false
 * @param {Function} [opt.funLog] 輸入警告輸出函數，格式為(msg, { fn, reason, key })=>{}，未給則用console.warn
 * @returns {Promise} 回傳Promise，resolve為映射伺服器端可用函數之物件，各函數輸入皆為單一物件，各函數回傳皆為Promise，用resolve與reject處理回傳結果；opt、opt.token、opt.url無效或首次建構時網址無法建立連線時以Error reject(見上)。所回傳之Promise帶有close函數：無輸入，回傳Promise(只會resolve)，重複呼叫(含於回呼內與關閉途中呼叫者)回同一個Promise；呼叫後停止重連並關閉連線，至多等2秒，仍未關閉者於Node.js強制中斷；瀏覽器不能強制中斷，2秒後逕行resolve，連線由瀏覽器自行結束；不再通知任何回呼，尚未落定之建構Promise維持不落定。.then()所回傳之新Promise不帶close，須保留原Promise
 * @example
 *
 * import WComorWebsocketClient from 'w-comor-websocket/dist/w-comor-websocket-client.umd.js'
 *
 * //opt
 * let opt = {
 *     url: 'ws://localhost:8080',
 *     token: 'token-of-user',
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
 * //WComorWebsocketClient, 保留所回傳之Promise以便日後呼叫pm.close()停止重連並關閉連線
 * let pm = new WComorWebsocketClient(opt)
 * pm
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
    let pendings = new Map() //已送出而等待回覆之呼叫, key為呼叫_id, value為{ reject }
    let timerReconn = null //重連計時器
    let gotFuncs = false //是否已取得過函數名單
    let closed = false //是否已呼叫close
    let endClose = function() {} //連線關閉時結束close之等待, 呼叫close當下連線已關閉者無須結束(瀏覽器於連線狀態變為已關閉後才依序發error與close, 於opt.error內呼叫close者其後仍有close事件)


    //close, 停止重連並關閉連線, 重複呼叫回同一個Promise, 只會resolve; 其後不再連線、不通知任何回呼, 尚未落定之建構Promise維持不落定
    //掛於所回傳之Promise, 先於任何提早返回(opt無效而已reject者亦可呼叫)
    pm.close = genClose(async function() {
        closed = true
        clearTimeout(timerReconn)
        failPendings('W_COMOR_CLOSED', 'client is closed before getting the reply')

        //check, 沒有連線或連線已關閉(等待重連、首次連線失敗後、於opt.close回呼內), 不會再有close事件可等
        if (wsc === null || wsc.readyState === wsc.CLOSED) {
            return
        }

        //timer, 逾時仍未關閉(對端不回關閉框)者強制中斷(瀏覽器無此方法), 其後直接結束而不再等事件
        let pmEnd = genPm()
        endClose = pmEnd.resolve
        let timer = setTimeout(function() {
            if (isfun(wsc.terminate)) {
                wsc.terminate()
            }
            pmEnd.resolve()
        }, CLOSE_WAIT_MS)
        wsc.close()
        await pmEnd
        clearTimeout(timer)
    })


    //notify, 通知使用者之回呼, 已關閉者不通知; 每一處通知皆經此, 不逐處各判以免漏判
    function notify(fn, ...args) {
        if (!closed) {
            callUser(fn, ...args)
        }
    }


    //ev
    let ev = new Evem()


    //rd, opt於建立時讀取一次, 不寫回呼叫端之opt
    let rd = getOptReader('w-comor-websocket WComorWebsocketClient', opt, { known: keysOpt })


    //token與url, 決定以何身分連往何處之鍵, 依序以rd.strict先讀: 未給(undefined、null)取預設, 給了而無效(含opt本身非一般物件)則以rd.strict所拋之錯誤(訊息為固定詞彙不含傳入之值)reject建構所回傳之Promise, 並於此結束(不讀其餘之鍵、不建立連線、不起重連計時器); url為字串而無法使用者同, 惟為ERR_URL
    let token = ''
    let url = ''
    try {
        token = rd.strict('token', '*', isEncodable, 'a non-empty well-formed string')
        url = readUrl(rd.strict('url', 'ws://localhost:8080', isestr, 'a non-empty string'))
        if (url === null) {
            throw new Error(ERR_URL)
        }
    }
    catch (err) {
        pm.reject(err)
        return pm
    }


    //其餘之鍵無效者取預設
    let fOpen = rd('open', null, isfun, 'a function', 'none')
    let fClose = rd('close', null, isfun, 'a function', 'none')
    let fError = rd('error', null, isfun, 'a function', 'none')
    let fReconn = rd('reconn', null, isfun, 'a function', 'none')


    //maxMessageBytes, 單則訊息之接收上限, 範圍與無效者之處置同伺服器端之同名選項
    let maxMessageBytes = rd.int('maxMessageBytes', 104857600, { min: 1, max: 2147483647 }, 'an integer from 1 to 2147483647')


    //notifyNoFuncs, 取得函數名單失敗之唯一出口: 通知opt.error, 沒有可用者則於opt.debug為true時警告, 每個行程一次(由rd.warn去除重複), 訊息為固定詞彙; 已關閉者皆不做
    function notifyNoFuncs(err) {
        if (closed) {
            return
        }
        if (fError === null) {
            rd.warn('error', 'a function to receive why the function list can not be obtained', 'none')
        }
        notify(fError, err)
    }


    //notifyError, 連線失敗之通知: 名單尚未取得者亦為取得名單失敗, 經notifyNoFuncs; 已取得者只通知opt.error
    function notifyError(err) {
        if (gotFuncs) {
            notify(fError, err)
        }
        else {
            notifyNoFuncs(err)
        }
    }


    //failPendings, 使等待回覆之呼叫失敗並清除其登記與監聽器
    function failPendings(code, message) {
        pendings.forEach(function(p, _id) {
            pendings.delete(_id)
            ev.removeAllListeners(_id)
            p.reject(genErr(code, message))
        })
    }


    //genRemoteErr, 由對端回覆之output產生錯誤, 取不到訊息者為'unknown error'(genErr之message不得為空字串, 否則拋錯而使該次呼叫永不落定)
    function genRemoteErr(output, extra) {
        return genErr('W_COMOR_REMOTE_ERROR', getErrorMessage(get(output, 'err')) || 'unknown error', extra)
    }


    //execFunction
    function execFunction(func, input = null) {
        let pmm = genPm()

        //check, 已關閉
        if (closed) {
            pmm.reject(genErr('W_COMOR_CLOSED', `client is closed, can not call: ${func}`))
            return pmm
        }

        //check, 尚未連線(含中斷後重連期間)立即失敗, 不排隊亦不於重連後重送
        if (wsc === null || wsc.readyState !== wsc.OPEN) {
            pmm.reject(genErr('W_COMOR_DISCONNECTED', `client is disconnected, can not call: ${func}`))
            return pmm
        }

        //_id
        let _id = genID()

        //payload, input無法序列化(如BigInt、循環參照)或序列化後消失(函數、Symbol、toJSON回傳undefined)者為null
        let payload = packField({ token, _id, func }, 'input', input)

        //check, 序列化時input之toJSON或存取器可能呼叫close: 其時本次呼叫尚未登記於pendings而不會由close拒絕, 故再判一次
        if (closed) {
            pmm.reject(genErr('W_COMOR_CLOSED', `client is closed, can not call: ${func}`))
            return pmm
        }

        //check, 無法傳輸者不送出
        if (payload === null) {
            pmm.reject(genErr('W_COMOR_INVALID_INPUT', 'can not serialize input'))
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

            //reject, 伺服器端之函數沒有正常完成(含驗證不通過、找不到函數)時以該錯誤reject, 對端未給之name與code不帶鍵
            if (r.reject) {
                let extra = {}
                if (get(r, 'output.name') !== undefined) {
                    extra.remoteName = r.output.name
                }
                if (get(r, 'output.code') !== undefined) {
                    extra.remoteCode = r.output.code
                }
                pmm.reject(genRemoteErr(r.output, extra))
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
                        pmm.reject(genErr('W_COMOR_DISCONNECTED', `can not send: ${func}`))
                    }
                    notifyError(err)
                }
            })
        }
        catch (err) {
            pendings.delete(_id)
            ev.removeAllListeners(_id)
            pmm.reject(genErr('W_COMOR_INVALID_INPUT', `can not send: ${func}`))
        }

        return pmm
    }


    //genFunc, 建立呼叫伺服器端函數func之函數
    function genFunc(func) {
        return function(input) {
            return execFunction(func, input)
        }
    }


    //takeFuncs, 由getFuncs之回覆建立操作物件並落定建構所回傳之Promise(重連後再取得者, 落定無作用); 不是名單者拋錯
    function takeFuncs(output) {

        //check, 回覆送達後才呼叫close者, 建構Promise維持不落定
        if (closed) {
            return
        }

        if (get(output, 'sys') !== 'sys' || !isarr(get(output, 'funcs'))) {
            throw genRemoteErr(output)
        }
        gotFuncs = true
        pm.resolve(bindFuncs(output.funcs, genFunc))
    }


    //onOpen
    function onOpen() {
        notify(fOpen)

        //getFuncs, 函數名單只採本連線此次呼叫之回覆; 取不到(對端拒絕、回覆不是名單)時每條連線恰通知error一次, 不成為未處理之rejection; 已關閉者(含fOpen內呼叫close)由execFunction拒絕而不送出
        execFunction('getFuncs', null)
            .then(takeFuncs)
            .catch(function(err) {

                //連線中斷已由close事件通知; 已關閉者由notifyNoFuncs略過
                if (err.code !== 'W_COMOR_DISCONNECTED') {
                    notifyNoFuncs(err)
                }

            })

    }


    //onMessage
    function onMessage(message) {
        // console.log('onMessage message', message)

        //message, 文字框於瀏覽器(含Web Worker)為字串, 於Node.js為Buffer而以UTF-8解碼; 以型別判定而不看執行環境; 瀏覽器之二進位框(Blob)轉出者不是JSON, 於下方略過
        if (typeof message !== 'string') {
            message = message.toString()
        }

        //data
        let data = j2o(message)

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

        //close, 結束close之等待, 不重連
        if (closed) {
            endClose()
            return
        }

        failPendings('W_COMOR_DISCONNECTED', 'connection is closed before getting the reply')
        notify(fClose)
        reconn()
    }


    //onError, 只通知error回呼, 不重連: 下層w-websocket-client於error之後不再強制close(), 由ws與瀏覽器於連線失敗或中斷之各路徑自行觸發close(error之後恰一次), 重連只掛在onClose(onError亦重連則一次失敗會重連兩次)
    function onError(err) {
        notifyError(err)
    }


    //onCreateFail, 下層無法建立連線(回傳error物件或建構拋錯): url與token於建構時讀一次, 此類為設定錯誤, 重試不會自癒; 首次建構(首次呼叫core)即遇者, 建構所回傳之Promise以固定訊息(不回顯網址與下層之錯誤, 不加code)reject並停止(不起計時器、不通知reconn); 其後之重連中再遇者(url不變, 實際上不會發生)維持重連. 連線被拒、DNS失敗、握手被拒等走error與close事件者不在此列(仍每次失敗重連一次)
    function onCreateFail(first) {
        wsc = null
        if (closed) {
            return null
        }
        if (first) {
            pm.reject(new Error(ERR_URL))
            return null
        }
        reconn()
        return null
    }


    let started = false //core是否已被呼叫過(判定首次建構)


    function core() {

        //check, 已關閉(如於opt.reconn回呼內呼叫close)
        if (closed) {
            return
        }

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
            wsOptions: { maxPayload: maxMessageBytes }, //只在Node端有作用, 瀏覽器端由下層忽略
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
        if (closed) {
            return
        }
        timerReconn = setTimeout(function() {
            notify(fReconn)
            core()
        }, 1000)
    }


    //core
    core()


    return pm
}


export default WComorWebsocketClient
