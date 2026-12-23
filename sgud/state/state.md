# 狀態(現況)

本檔記當前已開發功能之最新狀態:各功能做到哪裡、對應之規則帳本條目與測試檔、已知缺口與待辦、最近一次驗證.規則帳本(`sgud/rule/rulebook.md`)為藍圖,本檔為現況,兩者比對即知尚未做到者.只記現況,過程寫入`sgud/exp/experience.md`.

## 一、功能現況

| 功能 | 狀態 | 規則帳本 | 測試 |
| --- | --- | --- | --- |
| 伺服端:遠端輸入不使行程結束(連線`error`、`wss`之`error`、非物件訊息、函數執行全包、`onClientChange`失敗交`funLog`) | 已做到 | W1~W4 | `test/api-server.test.mjs`〈W1〉〈W2〉〈WR〉 |
| 伺服端:`authenticate`fail-closed(握手與每則訊息) | 已做到 | W5 | 〈W3〉 |
| 伺服端:依token之函數清單、固定詞彙錯誤訊息 | 已做到 | W6、W7 | 〈W4〉〈W5〉 |
| 伺服端:函數丟出或拒絕之值經wsemi `cvErr`回覆;回傳值無法傳輸者回`can not serialize output`拒絕(晚於1.1.75) | 已做到 | W3 | `test/api-server.test.mjs`〈W2〉、`test/api-client.test.mjs`〈C6〉 |
| 伺服端:連線設定(`opt`未給取預設〔晚於1.1.75〕、`port`嚴格整數、只讀不寫回、token解碼、`funcs`自有函數鍵) | 已做到 | W8 | 〈W6〉〈W7〉〈W8〉 |
| 伺服端:接收上限`opt.maxMessageBytes`(預設104857600) | 已做到 | W9 | 〈W9〉 |
| 使用端:`opt.url`/`opt.token`之讀取與握手/逐則使用(預設值、不寫回;token傳原值、編碼與網址組裝由下層負責;`url`可含路徑與既有查詢;`token`給了而無效或`opt`非一般物件即reject,不建立連線;首次建構即遇下層無法建立連線(網址無法解析、含片段、相對網址、非ws協定)者以固定訊息`invalid opt.url: can not create a connection`reject且不重連) | 已做到(下層相依`w-websocket-client ^1.0.119`) | C1、C3 | `test/api-client.test.mjs`〈C1〉〈C3〉〈C6〉 |
| 使用端:每次呼叫必定落定(`W_COMOR_INVALID_INPUT`、`W_COMOR_DISCONNECTED`、`W_COMOR_REMOTE_ERROR`;假值輸出;清除監聽與待回覆登記) | 已做到 | C2 | 〈C2〉 |
| 使用端:重連(固定1秒;一次連線失敗只重連一次,重連只掛在`onClose`;連線被拒、DNS失敗、握手被拒等走`error`與`close`事件者每次失敗重連一次,首次建構即遇之設定錯誤不重連)、函數綁定、回呼容錯 | 已做到 | C3~C5 | 〈C3〉〈C4〉〈C5〉 |
| 使用端與伺服器之端對端、新舊互通 | 已做到 | 三 | `test/api-client.test.mjs`〈C6〉、`test/api-compat.test.mjs` |

## 二、測試

* `test/api-server.test.mjs`:250案(伺服器於子行程執行,以離開碼證明行程未結束).
* `test/api-client.test.mjs`:210案(特殊字元token之案須下層`w-websocket-client`新版,現行相依即是).
* `test/api-compat.test.mjs`:14案(合法呼叫之新舊互通,以環境變數`CW_CLIENT_SRC`、`CW_SERVER_SRC`切換版本;舊版使用端固定連`ws://localhost:8080`且token恆為`*`,故以`CW_CLIENT_SRC`換成舊使用端時伺服器綁8080,三案依token之案略過,見規則帳本〈三〉).
* 輔助:`test/tools/comorWsTools.mjs`、`test/tools/comorWsChild.mjs`、`test/tools/comorWsStubWsc.mjs`(替身下層,只供〈C3〉重連時遇`{ error }`或拋錯之案;測試把使用端`src`複本到`test/_tmp/c3-later-error/`並把下層之匯入換為替身,案結束即刪).
* 執行:`npm test`(`mocha --parallel`,全套);單檔例:`npx mocha --no-parallel test/api-client.test.mjs --timeout 180000`.

## 三、已知缺口與待辦

* 使用端無`close()`,伺服端無停止之API(刻意不做,見規則帳本〈刻意不做與已知限制〉).
* 初次取得函數因驗證失敗而握手被拒時,使用端回傳之主Promise不落定(與同系列之socketio套件一致).
* 舊版使用端不認得`reject`旗標:伺服端函數失敗時,舊版使用端將`{ err, name, code }`當一般結果.
* 舊版使用端忽略`opt.url`、`opt.token`(固定連`ws://localhost:8080`、token恆為`*`);新使用端對未更新之舊伺服器,握手token經編碼而舊伺服器不解碼,需編碼之token無法往返(單純字元不受影響).
* 伺服端未給`opt`(`undefined`、`null`)即以預設啟動:埠8080、不驗證、無可呼叫之函數(依跨套件規格「`undefined`、`null`視為未給」,與`{}`同).
* 使用端之`opt.url`不得含片段(`#`之後有內容者,如`#frag`;尾端空片段`#`下層與`ws`視為無片段而可連,不屬保證之行為);此類無法建立連線之網址於首次建構即reject(見規則帳本C3).
* `opt.token`給了而無效(非字串、空字串、含孤立代理碼元)或`opt`本身非一般物件者,建構所回傳之Promise以固定訊息reject(舊版視為未給取`*`)。
* 伺服端對請求路徑為`//`(如`url`為`ws://host//`)之握手,token無法解析而交`authenticate`空字串(既有行為,伺服端測試〈W6〉已釘住).
* 呼叫無逾時:連線保持而伺服端不回覆時,該次呼叫不落定(連線中斷才以`W_COMOR_DISCONNECTED`落定);使用端之`open`/`close`/`reconn`/`error`回呼自行拋錯不受本套件隔離.
* 本套件之`authenticate`/`filterFuncs`/`onClientChange`與使用端回呼改為直接呼叫,`this`不再是`opt`(見README〈Breaking changes〉).
* README之`<!-- wpt:api -->`API表為自動產生,本輪未重產.
* `package.json`之版本、`dist/`、`docs/`未動(發布時自動產製).

## 四、最近一次驗證

2026-12-22(cw1209;錯誤回覆改`cvErr`、無法傳輸之拒絕、`opt`未給取預設):`npm test`474 passing、0 failing(不帶掛鉤,下層為安裝之`^1.0.119`);對HEAD之`src`跑新案集25案紅;變異檢查(只對改動行)38項殺37、等價1(`opt`明確檢查與`strictInt`同拋一訊息,附自訂變異證據);eslint 0、JSDoc無ERROR、README規格通過.新舊互通(舊版使用端、舊版伺服端)本輪未重跑.
