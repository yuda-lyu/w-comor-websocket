# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

測試之執行:`npm test`(全套);單檔例:`npx mocha --no-parallel test/api-server.test.mjs --timeout 180000`.案名前綴對應下列規則編號(伺服端`〈W1〉`至`〈W9〉`、`〈WR〉`、使用端`〈C1〉`至`〈C6〉`、`〈REG〉`為合法呼叫不變).

## 一、伺服端(`src/WComorWebsocketServer.mjs`)

| 規則 | 程式碼須長成什麼樣 | 盤點指令 | 站點全集與判準 | 測試 |
| --- | --- | --- | --- | --- |
| W1 遠端輸入不使行程結束 | 每條連線於`connection`處理函數之第一行掛`error`;訊息處理函數內之解析、`execFunction`、`send`皆不外拋;`ws`接收端之錯誤(未遮罩、RSV、無效opcode、無效UTF-8、超長控制框、無起始之延續框、超過上限)僅關閉該連線 | `git grep -n "\.on('error'" -- src` | `wss.on('error')`(報告為`reason:'start'`)、`wsc.on('error')`(第一個`on`);其他`on(...)`須不早於`error` | `test/api-server.test.mjs`〈W1〉(子行程伺服器,離開碼0且另一連線仍可呼叫) |
| W2 只處理一般物件之訊息 | 解析用`j2o(..., { returnWithStateAndMsg: true })`,`state`為`success`且`isobj`才處理;其餘(`null`、數字、字串、布林、陣列、無法解析、空)忽略,不呼叫`authenticate` | `git grep -n "returnWithStateAndMsg\|isobj" -- src/WComorWebsocketServer.mjs` | 1處 | 〈W1〉 |
| W3 函數執行全包 | `execFunction`之清單計算、驗證、執行皆在`try`內;函數拋錯或拒絕以`packErr`(經`maskDiagErr`,只取`err`、`name`、`code`)與`reject:true`回覆;被拒絕之值無法轉字串者回`unknown error`;回覆無法序列化者回固定`can not serialize output`與`reject:true`(請求之`_id`為極深巢狀陣列時,`JSON.parse`成功而`JSON.stringify`拋`RangeError`,故`send`之退回路徑再包一層,連`_id`亦無法序列化時回覆不帶`_id`,`send`永不拋錯);`readyState`非OPEN者不送出;`execFunction`因此不會拒絕,呼叫處不另加`.catch` | `git grep -n "packErr\|can not serialize output" -- src` | `execFunction`、`send` | 〈W2〉 |
| W4 執行期失敗交`funLog` | `onClientChange`(拋錯、拒絕、回傳非Promise)與伺服器啟動失敗,皆經`report(reason, what, err)`單一出口:`funLog(msg, { fn, reason })`,未給則`console.warn`;訊息只含固定詞彙與`getDiagBriefErr`摘要;`funLog`自身之拋錯與拒絕忽略;`onClientChange`收到之連線陣列為複本 | `git grep -n "report(" -- src` | `wss.on('error')`、`changeClients()`之同步與非同步兩條 | 〈WR〉 |
| W5 驗證fail-closed | `authenticate`拋錯、拒絕、回傳非Promise一律為驗證不通過;握手(`verifyClient`)與每則訊息同一判定函數;`authenticate`與`filterFuncs`給了而非函數於建構時拋`invalid opt.<key>: must be a function`,`undefined`與`null`為未給 | `git grep -n "authenticate(" -- src` | 握手1處、`execFunction`1處,皆經同一個`authenticate()` | 〈W3〉 |
| W6 函數清單依token | `getAllowedFuncs(token)`每次依token計算;`filterFuncs`收`funcs.slice()`;結果與`opt.funcs`自有且為函數之鍵取交集;呼叫時以`isestr(func)`、`funcs.includes`、`allowed.includes`、`isfun`四道驗證;共用清單建構後不再改寫 | `git grep -n "getAllowedFuncs\|funcs\.includes" -- src` | `getFuncs`與一般呼叫兩條路徑 | 〈W4〉 |
| W7 固定詞彙 | 回覆之錯誤訊息只有`can not authenticate token`、`can not find function`、`can not serialize output`,不含token、函數名稱、輸入、原生錯誤訊息 | `git grep -n "can not " -- src` | 3個字串,各1處 | 〈W5〉 |
| W8 連線設定 | `opt`須為一般物件(否則拋`invalid opt: must be a readable object`);`port`以`rd.strictInt('port', 8080, { use: 'port' })`(給了而無效者拋錯,未給8080);只讀不寫回;握手網址之token以`new URL`與`URLSearchParams`解碼,字面`+`保持`+`(相容未編碼之舊使用端),網址無法解析(如請求路徑為`//`,`new URL`拋錯)時token為空字串(字串型別,交`authenticate`判定);`Server running at`於`listening`事件後才輸出且含`opt.port`之值;`funcs`非物件者視為未給 | `git grep -nE "^\s+opt(\.[A-Za-z]+\|\[[^]]+\]) *=[^=]" -- src` 須為0 | 無寫回站點 | 〈W6〉〈W7〉〈W8〉 |
| W9 接收上限 | `opt.maxMessageBytes`(預設104857600,無效取預設)傳給`WebSocketServer`之`maxPayload` | `git grep -n "maxPayload" -- src` | 1處 | 〈W9〉 |

## 二、使用端(`src/WComorWebsocketClient.mjs`)

| 規則 | 程式碼須長成什麼樣 | 盤點指令 | 站點全集與判準 | 測試 |
| --- | --- | --- | --- | --- |
| C1 url與token | 建立時以`getOptReader`讀一次`url`(預設`ws://localhost:8080`)與`token`(預設`*`),須為非空字串且`token`須能被`encodeURIComponent`編碼(孤立代理字元者視為未給取預設,不拋`URIError`);握手之token經`encodeURIComponent`,每則訊息帶原值;不寫回呼叫端之`opt` | `git grep -nE "^[^*]*\bopt\.[A-Za-z]" -- src/WComorWebsocketClient.mjs` 須為0(程式碼區只經`rd`讀取,JSDoc不計) | `core()`1處、`execFunction`1處,皆用同一組已讀取之值 | 〈C1〉 |
| C2 呼叫必落定 | `execFunction`:未連線(含重連期間)立即`W_COMOR_DISCONNECTED`;輸入無法序列化立即`W_COMOR_INVALID_INPUT`且不登記;已送出者登記於`pendings`與`ev`;回覆帶該次`_id`即落定(`output`之真假不論),`reject`須恰為`true`才以`W_COMOR_REMOTE_ERROR`拒絕;連線關閉時`failPendings`;落定後`pendings`與監聽器皆清除;`send`回呼報錯或同步拋錯者結束該次呼叫並清除;遠端所帶之`err`與本地錯誤之`message`經`textOf`取字串(物件之`toString`非函數、`message`存取器拋錯者取空字串,不使呼叫不落定或拋出非預期例外) | `git grep -n "pendings\|removeAllListeners" -- src/WComorWebsocketClient.mjs` | 落定路徑5條:回覆(resolve、遠端拒絕)、`failPendings`、`send`回呼報錯、`send`同步拋錯,各自清`pendings`與`ev` | 〈C2〉 |
| C3 重連 | 連線關閉後先`failPendings`再`fClose`,每隔1秒呼叫`fReconn`並重建連線;原`wo`之函數仍可用 | `git grep -n "setTimeout" -- src/WComorWebsocketClient.mjs` | 1處 | 〈C3〉 |
| C4 函數綁定 | 只於`output.sys === 'sys'`且`isarr(output.funcs)`時重建`wo`;成員須`isestr`;以lodash `set`綁成巢狀,每個`set`獨立`try/catch`(路徑互相衝突如`a[0]`與`a.length`會拋`RangeError`,該筆略過其餘照綁) | `git grep -n "isarr\|isestr" -- src/WComorWebsocketClient.mjs` | `onMessage`1處 | 〈C4〉 |
| C5 回呼 | `open`、`close`、`error`、`reconn`非函數者略過;`getFuncs`失敗(非中斷)交`error`,不成為未處理之rejection | `git grep -n "isfun(" -- src/WComorWebsocketClient.mjs` | 6處(`open`、`close`、`reconn`各1,`error`3:`send`回呼、`getFuncs`失敗、下層錯誤) | 〈C5〉 |

## 三、端對端與互通

| 項目 | 內容 | 測試 |
| --- | --- | --- |
| 使用端與本套件伺服器之端對端 | 依token之清單、假值輸出、遠端失敗與遮蔽、無法序列化、並行亂序、token原值往返、驗證失敗不取得函數、超過接收上限之呼叫以`W_COMOR_DISCONNECTED`落定、伺服器重啟後自動重連 | `test/api-client.test.mjs`〈C6〉 |
| 新舊互通(合法呼叫) | 以環境變數`CW_CLIENT_SRC`、`CW_SERVER_SRC`指到他版本之`src`夾即可驗舊使用端對新伺服器、新使用端對舊伺服器;只含合法呼叫(輸出為真值、函數不拋錯、token為單純字元).舊版(1.1.67)使用端忽略`opt.url`、`opt.token`,固定連`ws://localhost:8080`且token恆為`*`:`CW_CLIENT_SRC`有設時測試檔進`FIXED`模式,伺服器綁8080,三個依token之案(一般token、`filterFuncs`依token、驗證失敗之token)略過 | `test/api-compat.test.mjs`;例:`CW_CLIENT_SRC=<舊版src夾> npx mocha --no-parallel test/api-compat.test.mjs` |

## 四、刻意不做與已知限制

* 不提供`close()`(使用端)與停止伺服器之API;使用端連線中斷後固定1秒重連,測試以`trackReconn`(`test/tools/comorWsTools.mjs`)於每案結束時清除其計時器.
* 連線中斷期間之呼叫不排隊、不於重連後重送.
* 重連後重新取得函數時`wo`以新物件重建,舊`wo`之函數仍可呼叫但不隨清單更新.
* `opt.reconn`於重連嘗試之前(而非連線成功時)呼叫.
* 初次取得函數(`getFuncs`)因驗證失敗而握手被拒時,使用端回傳之Promise不落定(握手錯誤交`opt.error`).
* 不提供TLS(`wss`)與連線速率限制.
* 呼叫不設逾時:連線保持、伺服端不回覆者不落定(與同系列套件一致);使用端自訂之`open`/`close`/`reconn`/`error`回呼拋錯不由本套件隔離.
* `opt.url`不得含查詢參數與`#`(下層以`/?token=`串接);新使用端對未更新之舊伺服器,需編碼之token無法往返.
* 傳輸格式(`token`、`_id`、`func`、`input`、`output`、`reject`)不變;舊版使用端不認得`reject`旗標,伺服端函數失敗時舊版使用端將`{ err, name, code }`當一般結果.

## 五、測試工具

`test/tools/comorWsChild.mjs`(子行程伺服器夾具,不裝任何全域錯誤處理器,故遠端輸入使行程結束時離開碼即為證據)與`test/tools/comorWsTools.mjs`(子行程管理、原生`ws`與`net`客戶端、框建構、夾具伺服器、`watchUnhandled`、`spyEvem`、`spyPendings`、`spyHttpRequest`、`trackReconn`、`settle`).測試之臨時檔放`test/_tmp/<案名>/`,本批測試未用.
