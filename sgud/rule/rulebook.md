# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

測試之執行:`npm test`(全套);單檔例:`npx mocha --no-parallel test/api-server.test.mjs --timeout 180000`.案名前綴對應下列規則編號(伺服端`〈W1〉`至`〈W12〉`、`〈WR〉`為W4之診斷出口、使用端`〈C1〉`至`〈C12〉`、`〈REG〉`為合法呼叫不變).案名前綴與規則編號不盡一一對應,以各列〈測試〉欄為準;`test/api-callback.test.mjs`、`test/api-transfer.test.mjs`、`test/api-close-reentry.test.mjs`、`test/api-funcs.test.mjs`、`test/api-json.test.mjs`、`test/api-nodes.test.mjs`、`test/api-user.test.mjs`、`test/api-core.test.mjs`、`test/unit-deps.test.mjs`之案名與同族套件一致,不帶前綴.盤點指令一律加`--untracked`,未入版控之檔亦計入.

同族套件(`w-comor-*`)共用者取自`w-comor-core`(W15):選項之讀取、請求之解析與執行、回覆之組成、診斷、`genClose`、`packField`、`bindFuncs`、`callUser`與使用端之通知,要改者改該套件,不於本套件另寫.網址之字元檢查(C1)由各套件自行實作而規則相同.

## 分冊索引

2026-12-30 起依類型分冊(只搬移,條號、節號、標題與內容不變).他處所引之「rulebook.md 之某條」依下表找到所在之檔.新增時編號續用、寫入所屬分冊,並更新本表.

| 檔 | 內容 | 條號或節 |
|---|---|---|
| `rulebook.md`(本檔) | 總說明、共用核心之接線、端對端與互通、服務端檢測原則之對照、刻意不做與已知限制、測試工具 | 〈共用核心之接線〉W15、〈三、端對端與互通〉、〈服務端檢測原則之對照〉、〈四、刻意不做與已知限制〉、〈五、測試工具〉 |
| `rulebook_server.md` | 伺服器端:遠端輸入不使行程結束、只處理一般物件之訊息、函數執行與回覆、診斷出口、驗證 fail-closed、函數清單依 token、固定詞彙、建構與連線設定、接收上限、關閉、非升級請求、函數於建立時取一次、單則訊息之元素數上限、函數得知呼叫者 | 〈一、伺服端〉W1～W14 |
| `rulebook_client.md` | 使用者端:url 與 token、呼叫必落定、重連、函數綁定、回呼與名單失敗、關閉、建構之 Promise 之落定、沒有可用之 `opt.error` 之提示、接收上限、錯誤不含憑證、錯誤不帶請求或連線物件 | 〈二、使用端〉C1～C5、C7～C12 |

## 共用核心之接線

**W15**:`w-comor-core`已提供者一律取用,不於本套件另寫:伺服端`SERVER_OPT_KEYS`、`MSG_TOO_MANY`、`readServerOpt`、`createServerKit`(取其`notices`、`parseRequest`、`verify`、`execute`、`packReply`、`changeClients`、`report`)、`genClose`;使用端`isEncodable`、`bindFuncs`、`genRemoteErr`、`genClose`、`packField`、`createClientNotifier`(取其`notify`、`notifyNoFuncs`、`notifyError`、`setGotFuncs`).共用函數本身之行為由該套件之測試驗證;本套件之測試驗其每一取用處確有接上:提示之時機與次數、各步驟之先後與次數、連線變更通知之失敗、回覆之組成.盤點:`git grep --untracked -n "w-comor-core" -- src`(兩端各匯入1處).測試:`test/api-core.test.mjs`,以及各規則所列之測試.

## 三、端對端與互通

| 項目 | 內容 | 測試 |
| --- | --- | --- |
| 使用端與本套件伺服器之端對端 | 依token之清單、假值輸出、遠端失敗(函數丟出之值經`cvErr`轉換)與遮蔽、回傳值無法傳輸之拒絕與其餘原樣、伺服端`opt`為`undefined`/`null`之連線、並行亂序、token原值往返、驗證失敗不取得函數、超過接收上限之呼叫以`W_COMOR_DISCONNECTED`落定、伺服器重啟後自動重連;連上之後token失效或可用函數減少者之呼叫以reject表達、恢復後同一`wo`可再呼叫;伺服器關閉後使用端自行重連直到其`close()` | `test/api-client.test.mjs`〈C6〉、`test/api-client-close.test.mjs`〈C6〉 |
| 網址比對 | 於子行程以`opt.url`建立使用端並攔下連線,比對實際開啟處(協定、主機、埠、路徑、查詢、帳密)與`new URL()`解析所得:Node.js攔`net`、`tls`之`connect`與`http(s).request`;瀏覽器用下層之瀏覽器建置檔、`ws`之瀏覽器入口與替身`WebSocket`.表列之收受與拒收各值,另以固定種子隨機拼接20000筆,不同者與收拒不符規則者皆須為0.下層或`ws`升版後重跑即知兩端解析是否仍一致 | `test/api-client.test.mjs`〈C1〉「opt.url之收受與實際連往之處」 |
| 新舊互通(合法呼叫) | 以環境變數`CW_CLIENT_SRC`、`CW_SERVER_SRC`指到他版本之`src`夾即可驗舊使用端對新伺服器、新使用端對舊伺服器;只含合法呼叫(輸出為真值、函數不拋錯、token為單純字元).舊版(1.1.67)使用端忽略`opt.url`、`opt.token`,固定連`ws://localhost:8080`且token恆為`*`:`CW_CLIENT_SRC`有設時測試檔進`FIXED`模式,伺服器綁8080,三個依token之案(一般token、`filterFuncs`依token、驗證失敗之token)略過 | `test/api-compat.test.mjs`;例:`CW_CLIENT_SRC=<舊版src夾> npx mocha --no-parallel test/api-compat.test.mjs` |

## 服務端檢測原則之對照

| 原則 | 狀態 | 規則與說明 |
| --- | --- | --- |
| D1 只有`true`才放行,檢查須有時限 | 滿足 | W5;`filterFuncs`回傳名單而非布林,適用時限與失敗即拒(W6) |
| D2 自訂路由須宣告誰能使用 | 不適用 | 無自訂路由 |
| D3 驗證之前不讀取本體,讀取時有上限 | 滿足 | 握手先驗證才收訊框,位元組上限見W9,元素數上限見W13,非升級請求不收本體見W11 |
| D4 未給驗證函數時啟動提示 | 滿足 | W5 |
| D5 單一錯誤出口,對外只回固定訊息 | 滿足 | W3、W4、W6、W7、W13、W14;函數自身拋出之錯誤以`cvErr`之結果回給呼叫端,屬設計 |
| D6 以實際路由對照權限表 | 滿足 | W11;沒有HTTP路由,任何路徑之升級請求走同一驗證 |

## 四、刻意不做與已知限制

* 使用端連線中斷後固定1秒重連,直到呼叫`close()`;`test/api-client.test.mjs`不呼叫`close()`,以`trackReconn`(`test/tools/comorWsTools.mjs`)於每案結束時清除其計時器.
* 取得函數名單之前即呼叫使用端`close()`者,主Promise不落定.
* 握手通過而取得名單失敗者(C5),連線仍在時不自行重新要求,待該連線中斷約1秒後重連才再取一次;主Promise於此之前不落定,重連後才失敗者先前取得之`wo`仍可呼叫.
* 使用端之每次連線與每次呼叫沒有時限;伺服端函數之執行沒有時限(`opt.checkTimeoutMs`只用於`authenticate`、`filterFuncs`與`getUserIdByToken`,同步函數執行中無法中斷).
* 伺服端`close()`時已在等候`authenticate`、`filterFuncs`或`getUserIdByToken`之請求,通過後仍會執行函數,其結果不送出(與執行中之函數同).
* 連線數沒有上限;訊息之深度沒有獨立上限,只由`opt.maxNodes`(W13)與`opt.maxMessageBytes`間接限制.
* `authenticate`、`filterFuncs`以`{ reason: 'cancelled' }`形狀之物件拒絕者,回報(W4)之錯誤訊息為空字串;拒收與回覆不受影響.
* 函數名稱之各段若為`then`、`toJSON`而不在最上層(如`a.then`、`a.toJSON`)則照綁(C4):使用端不可把`wo.a`直接交給`await`、由Promise回傳或交給`JSON.stringify`.
* `filterFuncs`限制的是能呼叫哪些函數,`getUserIdByToken`只告知函數呼叫者是誰(W14),能動哪些資料仍由各函數自行判定.
* 伺服端`opt.port`為`0`時,`onClientChange`之第2引數為呼叫端之原物件,其`port`仍為`0`.
* 連線中斷期間之呼叫不排隊、不於重連後重送.
* 重連後重新取得函數時`wo`以新物件重建,舊`wo`之函數仍可呼叫但不隨清單更新.
* `opt.reconn`於重連嘗試之前(而非連線成功時)呼叫.
* 初次取得函數(`getFuncs`)因驗證失敗而握手被拒時,使用端回傳之Promise不落定(握手錯誤交`opt.error`,每次重連各一次);未給`opt.error`又未開`opt.debug`者看不出原因(C9).
* 不提供TLS(`wss`)與連線速率限制;未給`opt.host`者監聽全部網路介面(中間層不因安全性改預設).
* 伺服端`opt`未給者與`{}`同:埠8080、不驗證、無可呼叫之函數(未給`authenticate`即一律通過,啟動時提示,見W5).
* 函數丟出或拒絕之值如何轉成回覆(含非錯誤物件之取字串規則、遮蔽範圍)全由wsemi `cvErr`決定,本套件不覆寫;其行為改變隨wsemi版本.
* 連線保持、伺服端不回覆者該次呼叫不落定(與同系列套件一致).
* 使用端自訂之`open`、`close`、`error`、`reconn`拋錯者,例外照樣浮現(Node.js預設結束行程),但不打斷本套件自己之步驟(C5);要避免行程結束者由使用方於回呼內自行接住.
* `opt.url`不得含片段(`#`之後有內容者,如`#frag`;下層回傳`{ error }`,首次建構即以固定訊息`invalid opt.url: can not create a connection`reject而不重連,見C3);只有尾端一個`#`者視為沒有片段,Node.js與瀏覽器皆可用(C1).
* `opt.url`於協定之後須恰為兩個斜線,多寫、少寫與反斜線寫法一律拒絕(C1);主機、埠與路徑之正規化依`new URL()`之規則.
* 新使用端對未更新之舊伺服器,需編碼之token無法往返.
* `opt.token`、`opt.url`給了而無效、`opt`非一般物件:主Promise以`rd.strict`之錯誤reject,不建立連線;此訊息為同系列`w-comor-*`套件沿用之標準,不改.
* 傳輸格式(`token`、`_id`、`func`、`input`、`output`、`reject`)之意義不變,回覆不再含請求之其他鍵(晚於1.1.76);`reject`旗標自晚於1.1.67之使用端起認得,更舊之使用端將函數失敗之`{ err, name, code }`與被拒、找不到函數之`{ err }`皆當一般結果.

## 五、測試工具

**相依宣告與實際載入一致**(四套件同一規則;`test/unit-deps.test.mjs`):`src/`載入之外部套件皆列於`package.json`之`dependencies`,或由所列之自有套件帶入;`dependencies`所列者皆由`src/`載入,不載入而仍須列出者於測試之`ALLOW`附理由(現無例外).以AST取得全部載入(`import`、`export from`、`import()`、`require()`),不以文字搜尋.

`test/tools/leak.mjs`(四套件同一份):走訪一值之各層屬性(含不可列舉者、存取器、`Map`與位元組內容),回傳含指定文字之位置,供〈C11〉斷言錯誤不含憑證.

`test/tools/comorWsChild.mjs`(子行程伺服器夾具,不裝任何全域錯誤處理器,故遠端輸入使行程結束時離開碼即為證據;設定`pool: true`時於同一行程內依stdin指令建立與關閉多個伺服器,事件以`id`區分,供案數多而各需一個伺服器之測試檔減少起行程;設定`extra: 'conv'`時另掛〈W2〉用之拋錯函數與回傳值函數,未給時函數清單不變)與`test/tools/comorWsTools.mjs`(子行程管理、原生`ws`與`net`客戶端、框建構、夾具伺服器、`watchUnhandled`、`spyEvem`、`spyPendings`、`spyHttpRequest`、`trackReconn`、`settle`、`startPool`、`makeMirror`)、`test/tools/comorWsLib.mjs`(`api-transfer`、`api-close-reentry`所用之連線、記錄與替身工具)、`test/tools/comorWsNsFuncs.mjs`(模組命名空間之`opt.funcs`夾具)與`test/tools/comorWsStubWsc.mjs`(替身下層,供〈C3〉重連時遇`{ error }`或下層拋錯之案〔公開API無法使`url`於重連時改變〕,、〈C4〉逐一給定名單之案〔`names`〕與〈C7〉由測試逐一驅動連線事件之案)、`test/tools/comorWsBind.mjs`(以指定名單建立使用端與逐一呼叫各名稱;兼作子行程之進入檔,比對綁定前後之全域狀態,比對本身附自驗)、`test/tools/comorWsUrlChild.mjs`(〈三〉網址比對之子行程)、`test/tools/comorWsCallbackChild.mjs`(C5各回呼站點拋錯與於回呼內關閉之子行程)、`test/tools/comorWsWorkerChild.mjs`(〈C2〉模擬Web Worker環境之子行程;各子行程皆由`comorWsTools.mjs`之`runChild`起,隱藏視窗).測試之臨時檔放`test/_tmp/<案名>/`:〈C3〉替身下層案把受測之使用端`src`複本到`test/_tmp/c3-later-error/`(只把下層之匯入換為同夾之替身,換前斷言原匯入恰出現一次),〈C4〉者為`c4-names/`與`c4-bind-child/`,案組結束即刪.

* **子行程經stdout回報之事件與ws連線之握手與回覆分屬兩條通道,無先後保證**(`api-server`測試):斷言事件(筆數、內容)前須先以事件等待取得之(`waitCount`、`authTokens`、`srv.waitEvent`;不以固定延時、不重試),等到某筆即其前之事件皆已讀入(事件經同一條stdout依序到達,故先等該次呼叫之`call`事件,再斷言其前之`auth`事件總數仍嚴格);取筆數之基準值前與斷言事件「未出現」前以`flushEvents`作柵欄(送一則帶唯一標記token之`getFuncs`,等該標記之`auth`事件出現).`boot()`後讀`ctor`、`listen`、`funLog`等於`listening`之前發出之事件,與已等過其後事件者,為同一條通道之序,可直接讀.盤點指令:`git grep -nE "\b(srv|s)\.(events|count)" -- test/api-server.test.mjs`,每處須屬上列三類之一.驗證:預載包裝`child.stdout.on('data')`使資料延後100與400 ms交給監聽器,全檔須全綠(修前於100 ms為40案紅).
