# 狀態(現況)

本檔記當前已開發功能之最新狀態:各功能做到哪裡、對應之規則帳本條目與測試檔、已知缺口與待辦、最近一次驗證.規則帳本(`sgud/rule/rulebook.md`)為藍圖,本檔為現況,兩者比對即知尚未做到者.只記現況,過程寫入`sgud/exp/experience.md`.

## 一、功能現況

| 功能 | 狀態 | 規則帳本 | 測試 |
| --- | --- | --- | --- |
| 伺服端:遠端輸入不使行程結束(連線`error`、`wss`之`error`、非物件訊息、函數執行全包、`onClientChange`失敗交`funLog`) | 已做到 | W1~W4 | `test/api-server.test.mjs`〈W1〉〈W2〉〈WR〉 |
| 伺服端:`authenticate`fail-closed(握手與每則訊息) | 已做到 | W5 | 〈W3〉 |
| 伺服端:依token之函數清單、固定詞彙錯誤訊息 | 已做到 | W6、W7 | 〈W4〉〈W5〉 |
| 伺服端:連線設定(`port`嚴格整數、只讀不寫回、token解碼、`funcs`自有函數鍵) | 已做到 | W8 | 〈W6〉〈W7〉〈W8〉 |
| 伺服端:接收上限`opt.maxMessageBytes`(預設104857600) | 已做到 | W9 | 〈W9〉 |
| 使用端:`opt.url`/`opt.token`之讀取與握手/逐則使用(預設值、不寫回、token編碼) | 已做到 | C1 | `test/api-client.test.mjs`〈C1〉 |
| 使用端:每次呼叫必定落定(`W_COMOR_INVALID_INPUT`、`W_COMOR_DISCONNECTED`、`W_COMOR_REMOTE_ERROR`;假值輸出;清除監聽與待回覆登記) | 已做到 | C2 | 〈C2〉 |
| 使用端:重連(固定1秒)、函數綁定、回呼容錯 | 已做到 | C3~C5 | 〈C3〉〈C4〉〈C5〉 |
| 使用端與伺服器之端對端、新舊互通 | 已做到 | 三 | `test/api-client.test.mjs`〈C6〉、`test/api-compat.test.mjs` |

## 二、測試

* `test/api-server.test.mjs`:218案(伺服器於子行程執行,以離開碼證明行程未結束).
* `test/api-client.test.mjs`:127案.
* `test/api-compat.test.mjs`:14案(合法呼叫之新舊互通,以環境變數`CW_CLIENT_SRC`、`CW_SERVER_SRC`切換版本;舊版使用端固定連`ws://localhost:8080`且token恆為`*`,故以`CW_CLIENT_SRC`換成舊使用端時伺服器綁8080,三案依token之案略過,見規則帳本〈三〉).
* 輔助:`test/tools/comorWsTools.mjs`、`test/tools/comorWsChild.mjs`.
* 執行:`npm test`(`mocha --parallel`,全套);單檔例:`npx mocha --no-parallel test/api-client.test.mjs --timeout 180000`.

## 三、已知缺口與待辦

* 使用端無`close()`,伺服端無停止之API(刻意不做,見規則帳本〈刻意不做與已知限制〉).
* 初次取得函數因驗證失敗而握手被拒時,使用端回傳之主Promise不落定(與同系列之socketio套件一致).
* 舊版使用端不認得`reject`旗標:伺服端函數失敗時,舊版使用端將`{ err, name, code }`當一般結果.
* 舊版使用端忽略`opt.url`、`opt.token`(固定連`ws://localhost:8080`、token恆為`*`);新使用端對未更新之舊伺服器,握手token經編碼而舊伺服器不解碼,需編碼之token無法往返(單純字元不受影響).
* 使用端之`opt.url`不得含查詢參數與`#`(下層以`/?token=`串接握手token);token為孤立代理字元者視為未給,取預設`*`.
* 呼叫無逾時:連線保持而伺服端不回覆時,該次呼叫不落定(連線中斷才以`W_COMOR_DISCONNECTED`落定);使用端之`open`/`close`/`reconn`/`error`回呼自行拋錯不受本套件隔離.
* 本套件之`authenticate`/`filterFuncs`/`onClientChange`與使用端回呼改為直接呼叫,`this`不再是`opt`(見README〈Breaking changes〉).
* README之`<!-- wpt:api -->`API表為自動產生,本輪未重產.
* `package.json`之版本、`dist/`、`docs/`未動(發布時自動產製).

## 四、最近一次驗證

2026-12-15:`api-server`218案、`api-client`127案、`api-compat`14案共359案,`npm test`連跑3次全綠;新舊互通(舊版1.1.67之使用端與伺服端各換上測試:11案過/3案略過、14案過、11案過/3案略過)見`sgud/exp/experience.md`本輪紀錄;eslint 0 error;變異檢查(抽樣:伺服端130/247、使用端110/253)之存活者皆已補案、移除或證明等價,未抽到之變異未檢查.
