# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

測試之執行:`npm test`(全套);單檔例:`npx mocha --no-parallel test/api-server.test.mjs --timeout 180000`.案名前綴對應下列規則編號(伺服端`〈W1〉`至`〈W9〉`、`〈WR〉`、使用端`〈C1〉`至`〈C6〉`、`〈REG〉`為合法呼叫不變).

## 一、伺服端(`src/WComorWebsocketServer.mjs`)

| 規則 | 程式碼須長成什麼樣 | 盤點指令 | 站點全集與判準 | 測試 |
| --- | --- | --- | --- | --- |
| W1 遠端輸入不使行程結束 | 每條連線於`connection`處理函數之第一行掛`error`;訊息處理函數內之解析、`execFunction`、`send`皆不外拋;`ws`接收端之錯誤(未遮罩、RSV、無效opcode、無效UTF-8、超長控制框、無起始之延續框、超過上限)僅關閉該連線 | `git grep -n "\.on('error'" -- src` | `wss.on('error')`(報告為`reason:'start'`)、`wsc.on('error')`(第一個`on`);其他`on(...)`須不早於`error` | `test/api-server.test.mjs`〈W1〉(子行程伺服器,離開碼0且另一連線仍可呼叫) |
| W2 只處理一般物件之訊息 | 解析用`j2o(..., { returnWithStateAndMsg: true })`,`state`為`success`且`isobj`才處理;其餘(`null`、數字、字串、布林、陣列、無法解析、空)忽略,不呼叫`authenticate` | `git grep -n "returnWithStateAndMsg\|isobj" -- src/WComorWebsocketServer.mjs` | 1處 | 〈W1〉 |
| W3 函數執行全包 | `execFunction`之清單計算、驗證、執行皆在`try`內;函數拋錯或拒絕以wsemi `cvErr(err)`(回`{ err, name?, code? }`,先遮憑證、永不拋錯、`err`恆為非空字串;本套件不另寫轉換)與`reject:true`回覆;回傳值經JSON序列化後會被省略者(函數、Symbol、`toJSON`回傳`undefined`,以`isOmitted`判;`undefined`除外,回覆不含`output`、使用端以`undefined`落定)與無法序列化者(BigInt、循環參照、`toJSON`拋錯,於`send`之序列化拋錯處理)一律回固定`{ err: 'can not serialize output' }`與`reject:true`;`send`之退回路徑再包一層,連`_id`亦無法序列化時回覆不帶`_id`,`send`永不拋錯(Node 26之`JSON.stringify`改為迭代式,純巢狀陣列已不拋`RangeError`,帶非函數`toJSON`鍵等走慢路徑之極深結構仍拋);`readyState`非OPEN者不送出;`execFunction`因此不會拒絕,呼叫處不另加`.catch` | `git grep -nE "cvErr\(\|isOmitted\|can not serialize output" -- src/WComorWebsocketServer.mjs` | 程式碼區(JSDoc與註解行不計):`execFunction`(`cvErr(`1處、`isOmitted`定義與呼叫各1)、`send` | 〈W2〉、〈C6〉 |
| W4 執行期失敗交`funLog` | `onClientChange`(拋錯、拒絕、回傳非Promise)與伺服器啟動失敗,皆經`report(reason, what, err)`單一出口:`funLog(msg, { fn, reason })`,未給則`console.warn`;訊息只含固定詞彙與`getDiagBriefErr`摘要;`funLog`自身之拋錯與拒絕忽略;`onClientChange`收到之連線陣列為複本 | `git grep -n "report(" -- src` | `wss.on('error')`、`changeClients()`之同步與非同步兩條 | 〈WR〉 |
| W5 驗證fail-closed | `authenticate`拋錯、拒絕、回傳非Promise一律為驗證不通過;握手(`verifyClient`)與每則訊息同一判定函數;`authenticate`與`filterFuncs`給了而非函數於建構時拋`invalid opt.<key>: must be a function`,`undefined`與`null`為未給 | `git grep -n "authenticate(" -- src` | 握手1處、`execFunction`1處,皆經同一個`authenticate()` | 〈W3〉 |
| W6 函數清單依token | `getAllowedFuncs(token)`每次依token計算;`filterFuncs`收`funcs.slice()`;結果與`opt.funcs`自有且為函數之鍵取交集;呼叫時以`isestr(func)`、`funcs.includes`、`allowed.includes`、`isfun`四道驗證;共用清單建構後不再改寫 | `git grep -n "getAllowedFuncs\|funcs\.includes" -- src` | `getFuncs`與一般呼叫兩條路徑 | 〈W4〉 |
| W7 固定詞彙 | 本套件自身產生之回覆錯誤訊息只有`can not authenticate token`、`can not find function`、`can not serialize output`,不含token、函數名稱、輸入、原生錯誤訊息(函數丟出之值經`cvErr`遮憑證後轉回,不屬本條) | `git grep -nE "'can not " -- src/WComorWebsocketServer.mjs` | 程式碼區(JSDoc不計):`authenticate token`、`find function`各1處;`serialize output`3處(`isOmitted`分支1、`send`退回路徑2) | 〈W5〉〈W2〉 |
| W8 連線設定 | `opt`未給(`undefined`、`null`)各鍵取預設,給了而非一般物件或無法讀取(`rd.opt`為`invalid`、`unreadable`)者拋`invalid opt: must be a readable object`;`port`以`rd.strictInt('port', 8080, { use: 'port' })`(給了而無效者拋錯,未給8080);只讀不寫回;握手網址之token以`new URL`與`URLSearchParams`解碼,字面`+`保持`+`(相容未編碼之舊使用端),網址無法解析(如請求路徑為`//`,`new URL`拋錯)時token為空字串(字串型別,交`authenticate`判定);`Server running at`於`listening`事件後才輸出且含`opt.port`之值;`funcs`非物件者視為未給 | `git grep -nE "^\s+opt(\.[A-Za-z]+\|\[[^]]+\]) *=[^=]" -- src` 須為0 | 無寫回站點 | 〈W6〉〈W7〉〈W8〉 |
| W9 接收上限 | `opt.maxMessageBytes`(預設104857600,無效取預設)傳給`WebSocketServer`之`maxPayload` | `git grep -n "maxPayload" -- src` | 1處 | 〈W9〉 |

## 二、使用端(`src/WComorWebsocketClient.mjs`)

| 規則 | 程式碼須長成什麼樣 | 盤點指令 | 站點全集與判準 | 測試 |
| --- | --- | --- | --- | --- |
| C1 url與token | 建立時以`getOptReader`讀一次;`token`安全相關,**先於其餘鍵**以`rd.strict('token', '*', isEncodable, ...)`讀:未給(`undefined`、`null`)取`*`;給了而不是可編碼之非空字串(非字串、空字串、含孤立代理碼元者),或`opt`本身非一般物件,則建構所回傳之Promise以`rd.strict`所拋之錯誤reject(訊息恰為`invalid opt.token: must be a non-empty well-formed string`或`invalid opt: must be a readable object`,不含傳入之值,不另加`code`),並於該處`return pm`——不讀其餘鍵、不呼叫`core()`、不起重連計時器、不呼叫任何回呼;`url`以`rd`讀(非空字串,無效取`ws://localhost:8080`);**傳給下層與每則訊息之token皆為原值,本層不自行`encodeURIComponent`**(編碼與網址組裝由下層`w-websocket-client`負責,自行編碼即雙重編碼),`url`可含路徑與既有查詢(既有之`token`參數被下層取代),不得含片段(`#`之後有內容者,如`#frag`);不寫回呼叫端之`opt` | `git grep -nE "^[^*]*\bopt\.[A-Za-z]" -- src/WComorWebsocketClient.mjs` 須為0(程式碼區只經`rd`讀取,JSDoc不計);`git grep -n "rd.strict\|pm.reject" -- src/WComorWebsocketClient.mjs` 程式碼區(註解不計)`rd.strict`1處且早於其他`rd(`、`pm.reject`2處(token拒收1、C3之`onCreateFail`首次建構1);`git grep -n "encodeURIComponent" -- src/WComorWebsocketClient.mjs` 程式碼區只有`isEncodable`內1處(判可編碼性,不用於組網址) | `core()`1處、`execFunction`1處,皆用同一組已讀取之值 | 〈C1〉〈C6〉 |
| C2 呼叫必落定 | `execFunction`:未連線(含重連期間)立即`W_COMOR_DISCONNECTED`;輸入無法序列化立即`W_COMOR_INVALID_INPUT`且不登記;已送出者登記於`pendings`與`ev`;回覆帶該次`_id`即落定(`output`之真假不論),`reject`須恰為`true`才以`W_COMOR_REMOTE_ERROR`拒絕;連線關閉時`failPendings`;落定後`pendings`與監聽器皆清除;`send`回呼報錯或同步拋錯者結束該次呼叫並清除;遠端所帶之`err`與本地錯誤之`message`經`textOf`取字串(物件之`toString`非函數、`message`存取器拋錯者取空字串,不使呼叫不落定或拋出非預期例外) | `git grep -n "pendings\|removeAllListeners" -- src/WComorWebsocketClient.mjs` | 落定路徑5條:回覆(resolve、遠端拒絕)、`failPendings`、`send`回呼報錯、`send`同步拋錯,各自清`pendings`與`ev` | 〈C2〉 |
| C3 重連 | 連線關閉後先`failPendings`再`fClose`,每隔1秒呼叫`fReconn`並重建連線;原`wo`之函數仍可用。**重連只掛在`onClose`**:`onError`只通知`fError`、不重連(下層`w-websocket-client`於`error`之後不再強制`close()`,`ws`與瀏覽器於連線失敗或中斷之各路徑自行觸發`close`恰一次;`onError`亦重連則一次失敗重連兩次);`core()`取得連線即失敗(下層拋錯或回傳`{ error }`,無`close`事件可等)由`onCreateFail(first)`處置:**首次建構(首次呼叫`core()`)即遇者為設定錯誤(`url`與`token`於建構時讀一次,重試不會自癒),建構所回傳之Promise以`new Error('invalid opt.url: can not create a connection')`reject(固定訊息,不回顯網址與下層之錯誤,不加`code`)並`return null`——不起計時器、不通知`reconn`、不呼叫其餘回呼**;其後重連中之`core()`再遇者(`url`不變,公開API無法觸發)維持`reconn()`;連線被拒、DNS失敗、握手被拒等走`error`與`close`事件者不受影響(每次失敗重連一次) | `git grep -n "setTimeout" -- src/WComorWebsocketClient.mjs` 1處;`git grep -nE "^\s+reconn\(\)" -- src/WComorWebsocketClient.mjs` 2處(`onClose`、`onCreateFail`之非首次),`onError`內須為0;`git grep -nE "onCreateFail\(first\)" -- src/WComorWebsocketClient.mjs` 3處(定義1、`core()`之`catch`與`error`檢查各1);`git grep -n "pm.reject" -- src/WComorWebsocketClient.mjs` 程式碼區2處(token拒收、`onCreateFail`首次) | 1處 | 〈C3〉(含「一次連線失敗只重連一次」:連線被拒、伺服端401各1案;下層回傳`{ error }`之網址5案:無法解析、含片段、含查詢與片段、相對網址、`ftp`,建構所回傳之Promise以固定訊息reject、夾具未收到握手、0個重連計時器、0次回呼,另逾1秒重連間隔仍0次`reconn`1案;替身下層(`test/tools/comorWsStubWsc.mjs`,公開API無法使`url`於重連時改變)4案:首次建構下層拋錯即reject1案,已連線過之後重連遇`{ error }`、首次嘗試連線失敗(未曾`open`)後重連遇`{ error }`、已連線過之後重連遇下層拋錯皆維持重連3案(其中已連線過者另斷言重連遇失敗後原`wo`之呼叫立即以`W_COMOR_DISCONNECTED`拒絕,即連線物件已歸零);重連後握手網址與每則訊息之token不變1案) |
| C4 函數綁定 | 只於`output.sys === 'sys'`且`isarr(output.funcs)`時重建`wo`;成員須`isestr`;以lodash `set`綁成巢狀,每個`set`獨立`try/catch`(路徑互相衝突如`a[0]`與`a.length`會拋`RangeError`,該筆略過其餘照綁) | `git grep -n "isarr\|isestr" -- src/WComorWebsocketClient.mjs` | `onMessage`1處 | 〈C4〉 |
| C5 回呼 | `open`、`close`、`error`、`reconn`非函數者略過;`getFuncs`失敗(非中斷)交`error`,不成為未處理之rejection | `git grep -n "isfun(" -- src/WComorWebsocketClient.mjs` | 6處(`open`、`close`、`reconn`各1,`error`3:`send`回呼、`getFuncs`失敗、下層錯誤) | 〈C5〉 |

## 三、端對端與互通

| 項目 | 內容 | 測試 |
| --- | --- | --- |
| 使用端與本套件伺服器之端對端 | 依token之清單、假值輸出、遠端失敗(函數丟出之值經`cvErr`轉換)與遮蔽、回傳值無法傳輸之拒絕與其餘原樣、伺服端`opt`為`undefined`/`null`之連線、並行亂序、token原值往返、驗證失敗不取得函數、超過接收上限之呼叫以`W_COMOR_DISCONNECTED`落定、伺服器重啟後自動重連 | `test/api-client.test.mjs`〈C6〉 |
| 新舊互通(合法呼叫) | 以環境變數`CW_CLIENT_SRC`、`CW_SERVER_SRC`指到他版本之`src`夾即可驗舊使用端對新伺服器、新使用端對舊伺服器;只含合法呼叫(輸出為真值、函數不拋錯、token為單純字元).舊版(1.1.67)使用端忽略`opt.url`、`opt.token`,固定連`ws://localhost:8080`且token恆為`*`:`CW_CLIENT_SRC`有設時測試檔進`FIXED`模式,伺服器綁8080,三個依token之案(一般token、`filterFuncs`依token、驗證失敗之token)略過 | `test/api-compat.test.mjs`;例:`CW_CLIENT_SRC=<舊版src夾> npx mocha --no-parallel test/api-compat.test.mjs` |

## 四、刻意不做與已知限制

* 不提供`close()`(使用端)與停止伺服器之API;使用端連線中斷後固定1秒重連,測試以`trackReconn`(`test/tools/comorWsTools.mjs`)於每案結束時清除其計時器.
* 連線中斷期間之呼叫不排隊、不於重連後重送.
* 重連後重新取得函數時`wo`以新物件重建,舊`wo`之函數仍可呼叫但不隨清單更新.
* `opt.reconn`於重連嘗試之前(而非連線成功時)呼叫.
* 初次取得函數(`getFuncs`)因驗證失敗而握手被拒時,使用端回傳之Promise不落定(握手錯誤交`opt.error`).
* 不提供TLS(`wss`)與連線速率限制.
* 伺服端`opt`未給者與`{}`同:埠8080、不驗證、無可呼叫之函數(未給`authenticate`即一律通過).
* 函數丟出或拒絕之值如何轉成回覆(含非錯誤物件之取字串規則、遮蔽範圍)全由wsemi `cvErr`決定,本套件不覆寫;其行為改變隨wsemi版本.
* 呼叫不設逾時:連線保持、伺服端不回覆者不落定(與同系列套件一致);使用端自訂之`open`/`close`/`reconn`/`error`回呼拋錯不由本套件隔離.
* `opt.url`可含路徑與既有查詢(既有之`token`參數被下層取代),不得含片段(`#`之後有內容者,如`#frag`;下層回傳`{ error }`,首次建構即以固定訊息`invalid opt.url: can not create a connection`reject而不重連,見C3);新使用端對未更新之舊伺服器,需編碼之token無法往返.
* `opt.token`給了而無效、`opt`非一般物件:主Promise以`rd.strict`之錯誤reject,不建立連線;此訊息為同系列`w-comor-*`套件沿用之標準,不改.
* 傳輸格式(`token`、`_id`、`func`、`input`、`output`、`reject`)不變;舊版使用端不認得`reject`旗標,伺服端函數失敗時舊版使用端將`{ err, name, code }`當一般結果.

## 五、測試工具

`test/tools/comorWsChild.mjs`(子行程伺服器夾具,不裝任何全域錯誤處理器,故遠端輸入使行程結束時離開碼即為證據;設定`extra: 'conv'`時另掛〈W2〉用之拋錯函數與回傳值函數,未給時函數清單不變)與`test/tools/comorWsTools.mjs`(子行程管理、原生`ws`與`net`客戶端、框建構、夾具伺服器、`watchUnhandled`、`spyEvem`、`spyPendings`、`spyHttpRequest`、`trackReconn`、`settle`)與`test/tools/comorWsStubWsc.mjs`(替身下層,供〈C3〉重連時遇`{ error }`或下層拋錯之案;公開API無法使`url`於重連時改變).測試之臨時檔放`test/_tmp/<案名>/`:〈C3〉替身下層案把受測之使用端`src`複本到`test/_tmp/c3-later-error/`(只把下層之匯入換為同夾之替身,換前斷言原匯入恰出現一次),案組結束即刪.

* **子行程經stdout回報之事件與ws連線之握手與回覆分屬兩條通道,無先後保證**(`api-server`測試):斷言事件(筆數、內容)前須先以事件等待取得之(`waitCount`、`authTokens`、`srv.waitEvent`;不以固定延時、不重試),等到某筆即其前之事件皆已讀入(事件經同一條stdout依序到達,故先等該次呼叫之`call`事件,再斷言其前之`auth`事件總數仍嚴格);取筆數之基準值前與斷言事件「未出現」前以`flushEvents`作柵欄(送一則帶唯一標記token之`getFuncs`,等該標記之`auth`事件出現).`boot()`後讀`ctor`、`listen`、`funLog`等於`listening`之前發出之事件,與已等過其後事件者,為同一條通道之序,可直接讀.盤點指令:`git grep -nE "\b(srv|s)\.(events|count)" -- test/api-server.test.mjs`,每處須屬上列三類之一.驗證:預載包裝`child.stdout.on('data')`使資料延後100與400 ms交給監聽器,全檔須全綠(修前於100 ms為40案紅).
