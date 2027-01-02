# 狀態(現況)

本檔記當前已開發功能之最新狀態:各功能做到哪裡、對應之規則帳本條目與測試檔、已知缺口與待辦、最近一次驗證.規則帳本(`sgud/rule/rulebook.md`)為藍圖,本檔為現況,兩者比對即知尚未做到者.只記現況,過程寫入`sgud/exp/experience.md`.

## 一、功能現況

| 功能 | 狀態 | 規則帳本 | 測試 |
| --- | --- | --- | --- |
| 兩端:同族套件共用者取自`w-comor-core`,不另寫(晚於1.1.80) | 已做到(`w-comor-core ^1.0.1`) | W15 | `test/api-core.test.mjs` |
| 伺服端:單則訊息之元素數上限`opt.maxNodes`(預設5000000),超過者不解析、不執行,只有該次呼叫失敗(晚於1.1.80) | 已做到 | W13 | `test/api-nodes.test.mjs` |
| 伺服端:函數得知呼叫者`opt.getUserIdByToken`,第2引數`{ userId }`;未給者只收到`input`(晚於1.1.80) | 已做到 | W14 | `test/api-user.test.mjs` |
| 伺服端:遠端輸入不使行程結束(連線`error`、`wss`之`error`、非物件訊息、函數執行全包、`onClientChange`失敗交`funLog`);診斷出口`getDiag`與`opt.logDetail` | 已做到 | W1~W4 | `test/api-server.test.mjs`〈W1〉〈W2〉〈WR〉、`test/api-server-access.test.mjs`〈WR〉 |
| 伺服端:`authenticate`恰為`true`才通過(握手與每則訊息),檢查函數之時限`opt.checkTimeoutMs`,未設驗證時啟動提示(晚於1.1.76) | 已做到 | W5 | 〈W3〉(兩個伺服端測試檔) |
| 伺服端:依token之函數清單,取得失敗回固定訊息;六則固定詞彙錯誤訊息;回覆只含`_id`、`output`、`reject`,凡函數沒有正常完成者皆帶`reject: true`;檢查函數與被呼叫函數之結果為陣列子類別者照常(晚於1.1.76) | 已做到 | W3、W6、W7 | 〈W2〉〈W4〉〈W5〉 |
| 伺服端:函數丟出或拒絕之值經wsemi `cvErr`回覆;回傳值只序列化一次,無法傳輸者與序列化後消失者回`can not serialize output`拒絕;請求之`_id`無法再序列化者回不帶`_id`之同一訊息(晚於1.1.76) | 已做到 | W3 | `test/api-server.test.mjs`〈W2〉、`test/api-client.test.mjs`〈C6〉、`test/api-transfer.test.mjs` |
| 伺服端:`getFuncs`為保留名稱,`opt.funcs`有同名者不列入名單、不執行,啟動時提示一次(晚於1.1.76) | 已做到 | W8 | `test/api-transfer.test.mjs` |
| 伺服端:函數名單與函數本體於建立時取一次,其後增刪改`opt.funcs`不影響已建立之服務,`this`為所給之`opt.funcs`(晚於1.1.79) | 已做到 | W12 | `test/api-funcs.test.mjs` |
| 使用端:單則訊息之接收上限`opt.maxMessageBytes`(預設104857600,只於Node.js有作用)(晚於1.1.79) | 已做到 | C10 | `test/api-client-limit.test.mjs`〈C10〉 |
| 使用端:`opt.error`與各呼叫之錯誤不含token與網址所帶之憑證,不帶請求或連線物件 | 已做到 | C11、C12 | `test/api-client-limit.test.mjs`〈C11〉、`test/api-core.test.mjs` |
| 輸入與結果經傳輸後成為何值(README之表) | 已做到 | C2、W3 | `test/api-json.test.mjs` |
| 相依宣告與實際載入一致 | 已做到 | 五 | `test/unit-deps.test.mjs` |
| 伺服端:建構回傳Promise(`{ port, close }`,`opt`無效與啟動失敗皆reject)、`opt.host`、`opt.port`為`0`、`opt.funcs`以一般物件判(含模組命名空間;讀不到或列舉即拋錯者拒絕啟動)、只讀不寫回、握手token之取得與解碼(路徑以`//`起首者亦同)(晚於1.1.76) | 已做到 | W8 | 〈W6〉〈W7〉〈W8〉、`test/api-transfer.test.mjs` |
| 伺服端:接收上限`opt.maxMessageBytes`(預設104857600,上界2147483647;壓縮前與壓縮後之大小皆不得超過);非升級請求回426並關閉,不收本體(晚於1.1.76) | 已做到 | W9、W11 | 〈W9〉〈W11〉 |
| 伺服端:`close()`(埠已釋放且`onClientChange`皆已呼叫才resolve;重複呼叫與於`onClientChange`內呼叫皆得同一個Promise)(晚於1.1.76) | 已做到 | W10 | `test/api-server-access.test.mjs`〈W10〉、`test/api-close-reentry.test.mjs` |
| 使用端:`opt.url`/`opt.token`之讀取與握手/逐則使用(預設值、不寫回;token傳原值、編碼與網址組裝由下層負責;`url`可含路徑與既有查詢;`token`、`url`給了而無效或`opt`非一般物件即reject,不建立連線;`url`只解析一次,去頭尾空白後不可含空白、控制字元或格式字元(後者晚於1.1.79),只收`ws`與`wss`且斜線恰為兩個,尾端一個`#`視為沒有片段,斜線數、主機之字元與長度、埠`0`不符者及首次建構即遇下層無法建立連線(含片段)者,以固定訊息`invalid opt.url: can not create a connection`reject且不重連;IPv6主機可用)(協定與主機之檢查晚於1.1.76) | 已做到(下層相依`w-websocket-client ^1.0.120`) | C1、C3 | `test/api-client.test.mjs`〈C1〉〈C3〉〈C6〉、`test/api-client-close.test.mjs`〈C1〉 |
| 使用端:每次呼叫必定落定(`W_COMOR_INVALID_INPUT`、`W_COMOR_DISCONNECTED`、`W_COMOR_REMOTE_ERROR`〔含被拒與找不到函數〕、`W_COMOR_CLOSED`;假值輸出;清除監聽與待回覆登記;序列化途中關閉者以`W_COMOR_CLOSED`拒絕;輸入只序列化一次,序列化後消失者亦以`W_COMOR_INVALID_INPUT`拒絕而不送出);收到之訊息以型別判定,可於Web Worker內使用 | 已做到 | C2 | 〈C2〉、`test/api-transfer.test.mjs` |
| 使用端:函數名單之綁定(名稱以路徑解讀,結果與名單次序無關,各層為一般物件;不提供之名稱(含`then`與`toJSON`,後者晚於1.1.79)整個略過,不留下空的上層,亦不影響其餘;只採自己所送`getFuncs`之回覆;與同族套件同一份`bindFuncs`)(晚於1.1.76) | 已做到 | C4 | `test/api-client.test.mjs`〈C4〉 |
| 使用端:重連(固定1秒;一次連線失敗只重連一次,重連只掛在`onClose`;連線被拒、DNS失敗、握手被拒等走`error`與`close`事件者每次失敗重連一次,首次建構即遇之設定錯誤不重連);四個回呼拋錯者例外照樣浮現而不打斷重連、取名單與各呼叫之落定(晚於1.1.76) | 已做到 | C3、C5 | 〈C3〉〈C5〉、`test/api-callback.test.mjs` |
| 使用端:`close()`,其後不再通知任何回呼(事件派送途中才關閉者亦同),重複呼叫與關閉途中之重入皆得同一個Promise;取得函數名單失敗每條連線通知`opt.error`一次(晚於1.1.76),沒有可用之`opt.error`者(含尚未取得名單時之連線失敗)於`debug`為`true`時每個行程提示一次(晚於1.1.77) | 已做到 | C5、C7、C9 | `test/api-client-close.test.mjs`〈C5〉〈C7〉、`test/api-nofuncs.test.mjs`、`test/api-close-reentry.test.mjs`、`test/api-callback.test.mjs` |
| 使用端與伺服器之端對端、新舊互通 | 已做到 | 三 | `test/api-client.test.mjs`〈C6〉、`test/api-compat.test.mjs` |

## 二、測試

* `test/api-server.test.mjs`:252案(伺服器於子行程執行,以離開碼證明行程未結束).
* `test/api-server-access.test.mjs`:171案(驗證、時限、提示、監聽位址、關閉、診斷出口、回覆形狀;多個伺服器共用一個子行程).
* `test/api-nofuncs.test.mjs`:46案(尚未取得名單之使用端:名單失敗與連線失敗而沒有可用之`opt.error`之提示,連線之中斷與失敗一律重連而主Promise不落定).
* `test/api-callback.test.mjs`:13案(使用端四個回呼之六個站點拋錯與於回呼內關閉,於子行程執行).
* `test/api-close-reentry.test.mjs`:7案(關閉途中之重入,名單之落定與失敗通知之間關閉).
* `test/api-transfer.test.mjs`:32案(輸入與輸出之傳輸、保留名稱、`opt.funcs`之讀取、陣列子類別).
* `test/api-core.test.mjs`:13案(共用核心每一取用處之接線、連線錯誤之內容).
* `test/api-nodes.test.mjs`:5案(單則訊息之元素數上限).
* `test/api-user.test.mjs`:7案(函數得知呼叫者).
* `test/api-client-close.test.mjs`:53案(使用端關閉、`opt.url`拒收、名單失敗通知、被拒之表達).
* `test/api-client-limit.test.mjs`:8案(使用端之接收上限、非ASCII之路徑與查詢、握手得431、連線錯誤不含憑證).
* `test/api-funcs.test.mjs`:6案(`opt.funcs`於建立時取一次、名單之交集).
* `test/api-json.test.mjs`:10案(各種值經傳輸後成為何值,同README之表).
* `test/unit-deps.test.mjs`:3案(`src/`載入之外部套件與`dependencies`一致).
* `test/api-client.test.mjs`:241案(特殊字元token之案須下層`w-websocket-client`新版,現行相依即是;IPv6實際連線1案,本機沒有`::1`者略過).
* `test/api-compat.test.mjs`:14案(合法呼叫之新舊互通,以環境變數`CW_CLIENT_SRC`、`CW_SERVER_SRC`切換版本;舊版使用端固定連`ws://localhost:8080`且token恆為`*`,故以`CW_CLIENT_SRC`換成舊使用端時伺服器綁8080,三案依token之案略過,見規則帳本〈三〉).
* 輔助:`test/tools/comorWsTools.mjs`、`test/tools/comorWsChild.mjs`、`test/tools/comorWsNsFuncs.mjs`(模組命名空間夾具)、`test/tools/comorWsStubWsc.mjs`(替身下層,供〈C3〉重連時遇`{ error }`或拋錯之案與〈C7〉逐一驅動連線事件之案;`makeMirror`把使用端`src`複本到`test/_tmp/<名稱>/`並把下層之匯入換為替身,案結束即刪)、`test/tools/comorWsBind.mjs`(以指定名單建立使用端,於子行程比對全域狀態)、`test/tools/comorWsUrlChild.mjs`(子行程:比對`opt.url`與實際開啟處,Node.js與瀏覽器兩種環境)、`test/tools/comorWsCallbackChild.mjs`(子行程:各回呼站點拋錯與於回呼內關閉)、`test/tools/comorWsWorkerChild.mjs`(子行程:模擬Web Worker環境).
* 執行:`npm test`(`mocha --parallel`,全套);單檔例:`npx mocha --no-parallel test/api-client.test.mjs --timeout 180000`.

## 三、已知缺口與待辦

* 伺服端函數之執行無時限,連線數無上限.皆見規則帳本〈刻意不做與已知限制〉.
* 取得函數名單之前握手被拒、名單失敗或呼叫`close()`者,使用端回傳之主Promise不落定(與同系列套件一致);握手通過而名單失敗者連線仍在時不自行重新要求.
* `reject`旗標自晚於1.1.67之使用端起認得:更舊之使用端將函數失敗之`{ err, name, code }`與被拒、找不到函數之`{ err }`當一般結果;新使用端對1.1.76以前之伺服端,被拒之呼叫仍resolve為`{ err }`.
* 舊版使用端忽略`opt.url`、`opt.token`(固定連`ws://localhost:8080`、token恆為`*`);新使用端對未更新之舊伺服器,握手token經編碼而舊伺服器不解碼,需編碼之token無法往返(單純字元不受影響).
* 伺服端未給`opt`(`undefined`、`null`)即以預設啟動:埠8080、監聽全部介面、不驗證(啟動時提示)、無可呼叫之函數(依跨套件規格「`undefined`、`null`視為未給」,與`{}`同).
* `authenticate`、`filterFuncs`以`{ reason: 'cancelled' }`形狀之物件拒絕者,回報之錯誤訊息為空字串(拒收與回覆不受影響;見規則帳本〈四〉).
* 使用端之`opt.url`不得含片段(`#`之後有內容者,如`#frag`);此類無法建立連線之網址於首次建構即reject(見規則帳本C3).
* `opt.token`、`opt.url`給了而無效或`opt`本身非一般物件者,建構所回傳之Promise以固定訊息reject(舊版視為未給取`*`)。
* 呼叫無逾時:連線保持而伺服端不回覆時,該次呼叫不落定(連線中斷才以`W_COMOR_DISCONNECTED`落定).
* 使用端之`open`、`close`、`error`、`reconn`回呼拋錯者,例外照樣浮現(Node.js預設結束行程);要避免行程結束者由使用方於回呼內自行接住.
* 本套件之`authenticate`/`filterFuncs`/`onClientChange`與使用端回呼改為直接呼叫,`this`不再是`opt`(見README〈Breaking changes〉).
* README之`<!-- wpt:api -->`API表為自動產生,已以產生器核對與JSDoc一致.
* `package.json`之版本、`dist/`、`docs/`未動(發布時自動產製).

## 四、最近一次驗證

### 改用共用核心(2027-01-02)

* 範圍:改用`w-comor-core`(W15)、`opt.maxNodes`(W13)、`opt.getUserIdByToken`(W14)、連線錯誤之內容(C12).Node v26.15.1,wsemi 1.9.138,w-comor-core 1.0.1.
* 全套`npm test`:881案,0 failing、0 pending(`api-callback` 13、`api-client` 241、`api-client-close` 53、`api-client-limit` 8、`api-close-reentry` 7、`api-compat` 14、`api-core` 13、`api-funcs` 6、`api-json` 10、`api-nodes` 5、`api-nofuncs` 46、`api-server` 252、`api-server-access` 171、`api-transfer` 32、`api-user` 7、`unit-deps` 3).ESLint 0錯.
* W13、W14 之各案於改動前之`src`皆紅;`api-core`只驗接線與維持不變之行為,改動前除驗證次數一案外亦綠.機械變異(本輪`src/`改動行,不抽樣):64 項,首輪被殺 60,補選測試檔重跑後轉被殺 1,等價 3,未處置 0.

### cm1884(2027-01-01)

* 範圍:`opt.funcs`於建立時取一次(W12)、使用端之接收上限(C10)、連線錯誤不含憑證(C11)、`toJSON`不綁定與網址之格式字元(C3)、相依宣告之守門.Node v26.15.1,wsemi 1.9.134.
* 全套`npm test`:867案,0 failing、0 pending,連跑2次;依賴升為 wsemi 1.9.135 後主控另跑一次相同.ESLint 0錯.
* 以改動前之`src`跑新增之案會紅;機械變異(本輪改動行,不抽樣):60 項,首輪被殺 52,補測試或補選測試檔重跑後轉被殺 8,未處置 0.

### cp1602(2026-12-26)

* 範圍:使用端取得名單失敗(含尚未取得時之連線失敗)而沒有可用之`opt.error`之提示(C9)、連線之中斷與失敗一律重連而主Promise不落定(C8).Node v26.15.1,wsemi 1.9.127.
* 全套`npm test`:836案,0 failing、0 pending(新增`api-nofuncs` 46).改動檔ESLint 0錯.
* 以改動前之`src`跑新增之案會紅;12項改動逐項改回皆使測試轉紅.

### ex1533b(2026-12-26)

* 範圍:輸入與輸出只序列化一次、`getFuncs`為保留名稱、不留空的上層、名單只採自己所送`getFuncs`之回覆、`close()`之重入與其後之通知、網址與`opt.funcs`之檢查、陣列子類別.Node v26.15.1,wsemi 1.9.127.
* 全套`npm test`:790案,0 failing、0 pending(`api-callback` 13、`api-client-close` 53、`api-client` 237、`api-close-reentry` 7、`api-compat` 14、`api-server-access` 171、`api-server` 252、`api-transfer` 32、`unit-util` 11).ESLint 0錯.
* 以改動前之`src`跑新增之案會紅;15項改動逐項改回皆使測試轉紅.改前改後之兩端各種組合,有效輸入與輸出之結果相同.
* 機器變異(相對本輪動工前之改動行與`src/util/`,不抽樣):234項中已判定216項,轉紅212、補案後轉紅2、等價2、逾時0;其餘18項(使用端之名單失敗、連線關閉、下層錯誤與重連之通知)尚未執行.
* 更早之改動行(相對已提交版569項)只跑過126項(2026-12-25),其餘443項未跑:伺服端之選項讀取、驗證與握手、請求處理與回覆,及使用端.
* 未驗:真瀏覽器與真Web Worker內之執行(以替身與Node.js模擬之環境驗過);`dist`未重建(試打包可成).
