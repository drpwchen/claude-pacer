# claude-pacer

Claude Code 用量 statusline＋額度警戒 hook＋配速判定，三件一組。

[English README → README.md](README.md) · [緣起與使用說明（blog）](https://drpwchen.com/posts/claude-pacer/)

```
重構auth middleware │ 5h ▓▓▓┃░░░ 42%·剩2h13m │ 7d ▓▓▓▓┃▓░ 71%·剩3d2h │ Ctx ▓▓░░░░ 34% │ Fable 5·high
重構auth…│5h▓▓░░42%│7d▓▓▓░71%│Ctx34%│Fable5·hi      ← 同一行在窄終端上的樣子
```

做 Claude Code statusline 的工具已經很多——
[ccusage](https://github.com/ccusage/ccusage)、
[ccstatusline](https://github.com/sirmalloc/ccstatusline)、
[CCometixLine](https://github.com/Haleclipse/CCometixLine)、
[cc-statusline](https://github.com/chongdashu/cc-statusline)、
[claude-powerline](https://github.com/Owloops/claude-powerline)⋯⋯
都很好用，挑你喜歡的就好。這套的
差異點在於：statusline 只給「人」看，擋不住半夜自主跑批次的 agent 把額度
燒光。claude-pacer 是共用同一份資料檔的三層：

1. **`statusline.cjs`** — 給你看的：5h／7d 用量、context window 滿度、
   （可選）對話主題。數字或長條兩種模式。
2. **`budget-guard.cjs`** — 給 Claude 看的：hook 在用量 85%／93% 時把
   「開始收尾」指令注入模型 context，長時間自主任務會優雅收尾而不是
   跑到一半斷頭。
3. **`usage_verdict.py`** — 給 agent 跑的：一行 GO／PACE／STOP 判定，
   內建 agent 最常算錯的視窗重置算術。

## 為什麼做這個

起點是半夜任務斷頭：睡前丟一個長時間自主任務給 Claude Code，凌晨兩點
撞到 5 小時用量上限被硬生生停掉，隔天起來 context 卡在半路、工作做一半。
撞牆後自動按 continue 的工具不少；這套的重點是撞牆「前」行為就改變：
85% 起 Claude 不再開新的大工程，93% 把手上的步驟收乾淨，然後自己排程
額度重置後從同一個對話接續。不會留下寫到一半的檔案或卡在中間的操作。

statusline 則解決重度多開時的日常小摩擦：

- **「這個視窗是在做什麼的？」**——多開幾個 session 就會忘，主題欄
  幫每個對話掛名牌。
- **「還剩多少可以跑？」**——用量長條疊上時間進度記號，一眼看出
  燒得比時鐘快還是慢。
- **「咦我模型開在哪個？」**——model＋effort 掛在最右邊，忘記切回來
  之前就會先看到，不會拿高階模型的額度跑雜事。
- **「context 快滿了嗎？」**——context 量表在突然 compact 之前先警告你。

## 安裝

**環境與成本。** Windows／macOS／Linux 都能跑。需要 Node.js（statusline＋guard）；
usage_verdict 需要 Python 3（選用）；不需要 npm 或 pip 套件。用量數字要 Claude Code
Pro/Max 訂閱（見下）。不需帳號、不需 API key、沒有任何網路呼叫，免費（MIT）。

```bash
git clone https://github.com/drpwchen/claude-pacer.git
```

在 `~/.claude/settings.json`：

```jsonc
{
  "statusLine": {
    "type": "command",
    "command": "node /path/to/claude-pacer/statusline.cjs"
  },
  "hooks": {
    "UserPromptSubmit": [{ "hooks": [{ "type": "command",
      "command": "node /path/to/claude-pacer/budget-guard.cjs" }] }],
    "PostToolUse": [{ "hooks": [{ "type": "command",
      "command": "node /path/to/claude-pacer/budget-guard.cjs" }] }]
  }
}
```

**macOS／Linux** 上，如果 Claude Code 是從 GUI 或 launch agent 啟動的，
`node` 請填絕對路徑：那種啟動方式不會繼承你 shell profile 的 PATH，
statusline 會安靜地不顯示。用 `which node` 取得路徑（Homebrew：
`brew install node` → Apple Silicon 是 `/opt/homebrew/bin/node`、
Intel 是 `/usr/local/bin/node`）。

statusline 可以單獨用；想要警戒功能再加 hooks。用量百分比來自
Claude Code 的 `rate_limits` statusline 資料（Pro/Max 訂閱才有；API key
計費沒有這種視窗）。

不動設定就能預覽兩種顯示模式：

```bash
node statusline.cjs --demo
```

應該會看到 statusline 在幾種寬度下，以數字與長條兩種模式各畫一次。

> 🧋 省了你時間的話，[請我喝杯飲料](https://drpwchen.com/support/)。

## 怎麼讀

| 欄位 | 意思 |
|---|---|
| `Ctx 147k` | context 裡的 token 數（< 200k 綠、< 400k 黃、以上紅）。`context_display: "pct"` 改顯示 Claude Code 給的百分比（`Ctx 34%`，附長條）——注意這個百分比的分母是 auto-compact 門檻，不是整個 window |
| `5h 42%` | 5 小時視窗已用百分比（方案沒有 5h 上限時不顯示） |
| `剩2h13m` | 視窗重置倒數 |
| `時58%` | 視窗「時間」已流逝百分比——用量% > 時間% 表示燒得比時鐘快 |
| `7d ⋯` | 7 天視窗的同三項 |
| `Fable 5·high` | 目前的 model 與 reasoning effort |

長條模式的 `┃` 記號是時間進度，**插在格子之間**（不佔用實心格，
所以填充比例永遠準確）：實心條超過記號＝燒得比時鐘快。緊湊版的
4 格條太粗、放記號會失真，所以不畫。顏色：綠 < 70% ≤ 黃 < 90% ≤ 紅。

整行是**自適應**的：先畫完整版，放不下就逐步降級——先試完整版＋
縮短主題，再降緊湊版（4 格長條配**剩餘時間**，因為長條本身已表達
用量），最後只剩百分比。終端寬度
讀 `$COLUMNS` 環境變數（Claude Code v2.1.153 起會設給 statusline；
fallback：stdout、再探測 console——Windows `mode con`／其他 `stty size`，
快取 15 秒）。偵測不到寬度就**維持完整版**，絕不用猜的降級。
config.json 的 `"width"` 可覆蓋偵測，`"tier"`（`full`／`compact`／
`minimal`）可直接釘死版型（一律單行）。

**放不下就換行，不截斷。** 降成緊湊版之前會先換行（`"wrap": "auto"`，預設）：
完整版連縮短主題都放不下時，`Ctx`＋模型移到第二行；第一行還是太寬，就連 `7d`
一起移下去。兩行各自再降級，所以窄 pane 裡仍看得到完整模型名和 context 長條，
而不是 `Opus 5.5·me…`。Claude Code 原生支援多行 statusline。
`"wrap": "never"`（或 `--no-wrap`）回到舊的單行行為。

Claude Code 會把 statusline 那一列縮排、右側也留邊，剛好 `$COLUMNS` 寬的行會被截掉。
版面是以 `$COLUMNS` 減 `"reserve"`（預設 `4`＝左縮排 2＋右邊界 2）來排。
Claude Code 設定裡有設 `statusLine.padding` 的話，把它加進 `reserve`；
右側通知仍會吃掉你的行，就再調大。

## 設定

設定檔在 `~/.claude/claude-pacer/config.json`（自己建；範例見
[config.example.json](config.example.json)）。CLI 參數會覆蓋設定檔。

| 鍵 | 預設 | 參數 | 意思 |
|---|---|---|---|
| `display` | `"bar"` | `--bar`／`--number` | 長條或數字 |
| `topic` | `true` | `--topic`／`--no-topic` | 顯示對話主題 |
| `context` | `true` | `--context`／`--no-context` | 顯示 context 欄 |
| `context_display` | `"tokens"` | `--context-display pct` | `tokens`：context 裡的 token 數（`147k`）；`pct`：Claude Code 的 `used_percentage`（分母是 auto-compact 門檻） |
| `context_yellow`／`context_red` | `200000`／`400000` | — | `Ctx` 變黃／變紅的 token 數；`null`＝依離 auto-compact 多遠上色 |
| `labels` | `"en"` | — | `"zh"` 顯示 剩／時 標籤 |
| `model` | `true` | — | 顯示 model＋reasoning effort（最右） |
| `topic_chars` | `20` | — | 主題截斷長度 |
| `bar_width` | `6` | — | 長條寬度（字元） |
| `width` | `null`（自動） | `--width N` | 自適應版型的終端欄寬；偵測不到＝維持完整版 |
| `tier` | `"auto"` | `--tier T` | 釘死版型：`full`／`compact`／`minimal` |
| `wrap` | `"auto"` | `--wrap never`／`--no-wrap` | `auto`：降級前先把 Ctx＋模型（再不夠連 7d）移到第二行；`never`：永遠單行 |
| `reserve` | `4` | `--reserve N` | Claude Code 自己佔掉的欄數（縮排＋右邊界）；有設 `statusLine.padding` 要加上去 |

state 目錄可用 `--dir <path>` 或 `$CLAUDE_PACER_DIR` 覆蓋（三支腳本通用）。

### 主題模式

預設開啟（`"topic": false` 或 `--no-topic` 可關）。依優先序解析：

1. **Session 標題** — Claude Code 自己生成（或 `/rename` 改過）的
   session name，最能代表這個對話在做什麼；
2. **Transcript summary** — compact 時寫入的摘要；
3. **第一句 user prompt** — 全新 session 的 fallback。

中日韓文標題會自動刪掉所有空格（沒有空格照樣好讀，窄螢幕上省下的
欄位很珍貴）。

## budget-guard

掛在 `UserPromptSubmit`＋`PostToolUse`（所以長自主任務跑到一半也會觸發），
讀 statusline 寫的 `limits.json`。

- **soft（85%）**：叫 Claude 收尾進行中的工作、別再開大工程。
- **hard（93%）**：叫 Claude 立刻收尾、排一個視窗重置後幾分鐘的一次性
  resume、向使用者回報、結束回合。
- **近重置豁免**（`near_reset_min`，預設 20）：視窗只剩 ≤20 分鐘時，
  撞牆的代價只是暫停到重置而已——soft 警告直接靜默；hard 降級成
  「照常工作，最壞就是短暫停一下，真撞牆再排一次性 resume」。
- **`builtin_auto_continue`**（預設 `false`）：`false` 時由 guard 自己排續跑——
  就是上面的 hard 警告（一次性 CronCreate；終端要關就 `handoff.md`＋resume
  腳本）。設成 `true` 則改靠 Claude Code 內建的 **Continue automatically at
  usage limit**（`/config`）續跑。那個功能只接回「被限制打斷」的回合，所以
  這個模式下 guard 絕不叫 Claude 停：soft 警告靜默，hard 警告改成「繼續跑、
  先存好進行中的狀態、別再放新的 subagent 波次」——subagent **不會**自動續跑
  （撞牆就 failed，重置後要由主 session resume）。v0.1.6 曾以 `true` 為預設；
  作者的多 session 實際使用中內建續跑從沒觸發過，v0.1.7 改回——確定它在你的
  環境真的會動再開。
- **限制：guard 只跟得上取樣速度。** 用量是在 statusline 渲染時才讀到（約 2
  分鐘一次）。一群 agent 每分鐘燒好幾 % 時，可能兩次取樣之間就從 93% 以下
  直接撞牆——警告來不及送到，也就排不了續跑。這種批次請用
  `usage_verdict.py`／配速模式控制派工，別指望 hard 警告。
- 警告**每個 session 各自觸發、每 10 分鐘重新武裝**——多個並行
  session/agent 都聽得到，不會只有第一個聽到。
- 視窗已重置時保持沉默（過期的高數字不會誤報）。
- **配速模式（選用）**：建 `<state-dir>/pace.json` 寫
  `{"on": true, "agents": 5}`，未達門檻也會定期注入用量狀態行——
  dispatcher 帶一群 subagent 跑批次時用。跑完刪掉。

門檻與間隔在 `config.json` 的 `guard` 區。

## usage_verdict.py

```
$ python3 usage_verdict.py     # Windows 用 `python`
GO — 5h at 42%, 133 min left, behind pace (0.75 = 42% used / 56% elapsed), projected ~75% at reset. [7d: 7d 71% (resets 10-09 13:00) — not near cap, ignore] headroom available, can dispatch more. (...)
```

Exit code：0=GO、1=PACE、2=STOP、3=無資料。`--json` 給程式吃。

沒有 5h 上限的方案（Claude Code 只送 `seven_day`）改依 7d 視窗判斷：從週初到
7d 重置畫一條理想線（週中被免費重置就從那裡重畫），在線上或落後＝GO，超前 10 點
以上或照速度會在重置前 12 小時以上用滿＝PACE，95% 以上＝STOP。輸出開頭是
`GO — 此方案無 5h 上限，依 7d：…`。
輸出順序固定：判定 → 核心理由 → `[7d: …]` → 選用的補充說明。呼叫端就算
把整行截短（例如只留 200 字），7d 那段也還在。

為什麼要腳本、不直接看數字？因為 agent（跟人）常犯四個錯：

1. **重置算術** — `limits.json` 只在 statusline 渲染時更新，重置後仍顯示
   舊的 90 幾 %。只要 `now > resets_at`，用量就是 ~0%，不必花 token 驗證。
2. **7d 假警報** — 7d 視窗若在目前 5h 視窗結束「之前」就重置，再高的
   7d % 都不構成限制。判定會幫你忽略。
3. **看配速，不只看燒速** — *pace*＝已用 % ÷ 5h 視窗已過時間 %（小於 1
   ＝落後進度、還有餘裕）。投影取「整個視窗的平均速率」和「近 30 分鐘趨勢
   （只外插到取樣涵蓋的長度）」兩者較大的那個。只靠投影超標，要 pace ≥ 0.9
   才判 PACE——落後進度時的一波突發派工只會被報告，不會被當成要減速。
   視窗開頭 20 分鐘內，投影不會單獨觸發 PACE（開窗 1 分鐘用 1% 會「投影」
   出 300%），只看 soft 門檻。硬門檻 STOP 一樣永遠優先。
4. **把明天的重置看成今天** — 重置時刻跟現在同一天時印 `HH:MM`，不同天印
   `MM-DD HH:MM`。`budget-guard.cjs` 的警告用同一套規則。

`USAGE_VERDICT_NOW=<epoch 秒>` 可以固定時鐘（`usage_verdict.py` 和
`budget-guard.cjs` 都吃）；`test_usage_verdict.py` 就是靠它（只用標準庫：
`python3 test_usage_verdict.py`）。statusline 版面有自己的快照測試
（`node test_statusline.cjs`，零依賴），一樣用它固定時鐘。

**只留一份正本（選用）。** `budget-guard.cjs` 叫 agent 跑的是它旁邊那支
`usage_verdict.py`。如果你也想在共用位置呼叫判定（其他腳本、dispatcher、
dotfiles repo），把正本裝成 `~/.claude/scripts/usage_verdict.py`，再把
`extras/usage_verdict_shim.py` 以 `usage_verdict.py` 的檔名複製到
`budget-guard.cjs` 旁邊（`~/.claude/hooks/<資料夾>/`）。shim 會帶著同樣的
參數執行正本，輸出和 exit code 都一樣，要改只改正本那一份。

`--ratio` 從累積的歷史資料實測你方案的 7d/5h 額度比——排多天批次工作
時有用（兩個視窗官方是獨立的，沒有公開換算式）。

## 硬上限後自動續跑（extras）

hard 警戒觸發且終端必須關閉時，Claude 寫好 `handoff.md`，排程在視窗
重置後幾分鐘用 `claude -p` 繼續工作。沒設 `resume_hint` 時，guard 會自動
指名你這個 OS 的腳本（前提是 `extras/` 跟 `budget-guard.cjs` 放在一起，
也就是直接從 clone 下來的目錄執行）：

- **Windows** — `extras/windows/` 註冊一次性 Scheduled Task（關終端、
  登出都撐得住）。使用前改一下工作目錄那行。
- **macOS／Linux** — `extras/unix/schedule-resume.sh` 用 `nohup` 掛計時
  （關終端撐得住；要撐過登出／重開機改用 `at`、cron 或 launchd 註冊
  同一個指令）。

## 會寫哪些檔案

全部都在 state 目錄（預設 `~/.claude/claude-pacer/`）：`limits.json`
（最新視窗快照）、`limits-history.jsonl`（燒速取樣，約 2 分鐘一筆，
256 KB 自動修剪）、`topics.json`（主題快取）、`guard-state.json`，加上
你自己的 `config.json`／`pace.json`。完全本機，任何地方都沒有網路呼叫。

## 限制

- 用量數字只有 Pro/Max 訂閱才有；API key 計費沒有 5h／7d 視窗可讀。
- guard 的反應速度取決於 statusline 的取樣（約每 2 分鐘一次）。多個 agent 同時
  以每分鐘數 % 的速度燒額度時，可能在兩次取樣之間就撞到上限，警告來不及送達
  （見上方 budget-guard）。
- guard 只是注入指令，無法強制 Claude 停手；subagent 撞上限後不會自動續跑。
- 5h 與 7d 視窗互相獨立，官方沒有公布換算方式，所以這裡不做任何推算。

## 相關工具

[codex-pacer](https://github.com/drpwchen/codex-pacer)——同樣的一行、同樣的概念，給 Codex CLI 用。
[agy-pacer](https://github.com/drpwchen/agy-pacer)——給 Antigravity CLI 用。

## 🌱 AI agent 新手起點

這個工具是我個人 AI 工作流的一部分。想從零開始學怎麼用 Claude Code 這類 AI
agent（不需要程式背景），可以從我的入門系列開始：

1. [從零開始：安裝、看懂 GitHub、跑起你的第一個工具](https://drpwchen.com/posts/getting-started/)
2. [怎麼跟 AI agent 講話：心法、元技能與規則檔](https://drpwchen.com/posts/talking-to-agents/)
3. [自動化流程不是設計出來的，是長出來的](https://drpwchen.com/posts/growing-your-workflow/)

這個工具本身的來龍去脈 →
[為什麼我需要一個會踩煞車的 statusline](https://drpwchen.com/posts/claude-pacer/)

所有工具與文章的全貌 → [drpwchen.com/map](https://drpwchen.com/map/)

## License

MIT

## Support 支持

覺得這個工具有幫助嗎？歡迎[請我喝飲料](https://drpwchen.com/support/) 🧋
If this tool helped you, you can [buy me a drink](https://drpwchen.com/en/support/).
