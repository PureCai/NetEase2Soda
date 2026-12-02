---
name: qishui-playlist-repair
description: 修复汽水音乐歌单里变灰/无版权歌曲，并对照网易云来源歌单逐首查漏补缺。读取两端客户端本地数据、截图 OCR 汽水歌单、调用汽水站内搜索接口批量找可播放替代版本、生成清单；用户明确同意时可备份后写回歌单，并用歌词指纹区分"同曲不同版本"和"换错歌"。
whenToUse: 用户在 Windows 上把网易云歌单迁移到汽水音乐后，出现歌曲变灰、缺失、版本/歌手不对，需要逐首找回可播版本或核对缺口时。
metadata:
  version: 1.3.1
---
# 汽水歌单修复（qishui-playlist-repair）
可复跑流水线：**读网易云源 → 截图 OCR 汽水歌单 → 比对 → 站内搜索替代 → 出清单 →（可选）写回 → 歌词核验**。默认只读；写回需用户明确同意并先备份。
## 包内 7 个文件

| 文件 | 作用 |
|---|---|
| `SKILL.md` | 本文档 |
| `config.json` | 路径/屏幕布局/搜索参数 |
| `install.ps1` | 安装到 `%USERPROFILE%\.dsh\skills\` |
| `setup.ps1` | `-Action find` 定位两端客户端；`-Action cookies` 导出汽水登录态（写回用） |
| `capture.ps1` | 截图汽水歌单 / 对任意目录做 Windows OCR |
| `repair.py` | 流水线入口：`extract / pages / soda-list / diff / report / apply-plan / lyric-entries / classify / calibrate` |
| `soda.cjs` | 汽水 API：`search / playlists / detail / appendmedia / deletemedia / deleteplaylist / applyplan / lyrics` |
## 前提
- Windows 10/11，已登录 **汽水音乐 PC 客户端** 和 **网易云音乐 PC 客户端**
- Python 3（Pillow、openpyxl）、Node.js 22+（用到 `node:sqlite`）
- 目标歌单页面打开并保持前台，采集期间不要动鼠标键盘
- 搜索接口匿名可用；写回/读歌单列表需要本机登录 cookie，cookie 只在本地内存签名，不落盘、不外传
## 配置
先自动定位（会填 `soda.appDir`、`netease.dataRoot`）：
```powershell
powershell -ExecutionPolicy Bypass -File "$SKILL\setup.ps1" -Action find -WriteConfig
```
关键字段：`soda.appDir`、`soda.dataDir`、`netease.dataRoot`、`soda.listPoint`、`soda.screenshots/scrollNotches/scrollWaitMs`、`layout.*`（换分辨率用 `repair.py calibrate` 校准）、`search.*`。
## 流程（默认只读）
```powershell
$SKILL="C:\Users\<you>\.dsh\skills\qishui-playlist-repair"; $WORK="C:\path\to\work"; $CONFIG="$SKILL\config.json"
# 1) 截图汽水歌单（先把列表拖到顶部）
powershell -ExecutionPolicy Bypass -File "$SKILL\capture.ps1" -Config $CONFIG -Work $WORK
# 2) 放大裁剪成 OCR 页
python "$SKILL\repair.py" pages --config $CONFIG --shots "$WORK\shots" --out "$WORK\pages"
# 3) OCR（Windows.Media.Ocr，zh-Hans）
powershell -ExecutionPolicy Bypass -File "$SKILL\capture.ps1" -SkipCapture -Config $CONFIG -Work $WORK -OcrDir "$WORK\pages" -OcrOut "$WORK\ocr-pages.json"
# 4) 整理成汽水歌单（灰色行按像素亮度判定；识别不出的标题会导出 4x 行图到 $WORK\rowcrops）
python "$SKILL\repair.py" soda-list --config $CONFIG --shots "$WORK\shots" --ocr "$WORK\ocr-pages.json" --out "$WORK\soda\soda-list.json" --work $WORK
#    有 unresolved 时：先 OCR 行图再重跑（标题仍缺可用 --manual-titles fixes.json）
#    powershell -File "$SKILL\capture.ps1" -SkipCapture -OcrDir "$WORK\rowcrops" -OcrOut "$WORK\ocr-rows.json"
# 5) 读网易云源（默认 specialType=5 我喜欢的音乐；也可 --playlist-id / --playlist-name）
python "$SKILL\repair.py" extract --config $CONFIG --out "$WORK\netease"
# 6) 比对：缺失 / 多余 / 完全一致 / 版本或歌手不符
python "$SKILL\repair.py" diff --soda "$WORK\soda\soda-list.json" --netease "$WORK\netease\netease-songs.json" --out "$WORK\diff"
# 7) 站内搜索（并发 4、限速 120ms）
node "$SKILL\soda.cjs" --config $CONFIG --work $WORK search --targets "$WORK\diff\search-targets.json" --out "$WORK\search\results.jsonl"
# 8) 匹配替代版本 + 生成报告（xlsx/md/json）
python "$SKILL\repair.py" report --targets "$WORK\diff\search-targets.json" --results "$WORK\search\results.jsonl" --soda "$WORK\soda\soda-list.json" --netease "$WORK\netease\netease-songs.json" --diff "$WORK\diff\diff-data.json" --out "$WORK\report"
```
## 写回歌单（可选，需用户明确同意）
会删灰色行、把替换曲目追加到列表**最前**（接口是 prepend），原歌单其余顺序不变；先备份再执行。
```powershell
# 导出登录态（会短暂关闭并重启汽水，约 20 秒）
powershell -ExecutionPolicy Bypass -File "$SKILL\setup.ps1" -Action cookies -Config $CONFIG -Work $WORK
node "$SKILL\soda.cjs" --config $CONFIG --work $WORK playlists
node "$SKILL\soda.cjs" --config $CONFIG --work $WORK detail <playlist_id>
# 生成写回计划（自动跳过已在歌单/重复候选；备份写到 $WORK\soda-playlist-backup-before-apply.json）
python "$SKILL\repair.py" apply-plan --detail "$WORK\detail-<playlist_id>.json" --soda "$WORK\soda\soda-list.json" --report "$WORK\report\replacement-report.json" --work $WORK
node "$SKILL\soda.cjs" --config $CONFIG --work $WORK applyplan <playlist_id>
node "$SKILL\soda.cjs" --config $CONFIG --work $WORK detail <playlist_id>  # 复核行数 = 原行数 - 删除数 + 新增数
```
规则：只改用户确认的那一个歌单；不要动「我喜欢的音乐」「抖音收藏的音乐」等系统歌单；失败按 `apply-plan.json` 反向回滚。
## 版本/歌手不符核验（歌词指纹）
两边版权不同时“删旧+加原版”通常不成立，先判断是不是同一首歌。
```powershell
python "$SKILL\repair.py" lyric-entries --report "$WORK\report\replacement-report.json" --netease "$WORK\netease\netease-songs.json" --detail "$WORK\soda-playlist-backup-before-apply.json" --out "$WORK\lyric-entries.json"
node "$SKILL\soda.cjs" --config $CONFIG --work $WORK lyrics
python "$SKILL\repair.py" classify --lyric "$WORK\lyric-compare.jsonl" --out "$WORK\version-mismatch-disposition.csv"
```
分类：**A 现替代即同曲→保留**（版权不同的最优解）；**B 现替代错歌→换候选**；**C/D 人工**。阈值：相似度 ≥0.5 同曲，0.5~0.6 人工复核。
## 判定规则（摘要）
- 标题归一（去括号/标点）+ 歌手优先 + 专辑/时长辅助
- 原版（同名同歌手、专辑时长接近）> 同歌手其他版本 > 译写不同 > 翻唱
- 灰色行→替换为站内可播版本；缺失行→补回；版本不符→先歌词核验再决定
- 站内确实没有原版时，保留可播替代版本并记录台账，不要删
## 关键坑
1. **`ELECTRON_RUN_AS_NODE`**：环境里带这个变量会让汽水启动即崩，启动客户端前必须移除
2. **Cookies 被客户端独占锁**：`setup.ps1 -Action cookies` 会先关客户端再复制，然后重启
3. **OCR 短标题易漏**（1~2 字）：用 4x 行图二次 OCR，或 `--manual-titles` 手工补
4. **采集时窗口失焦**：截图会混入其它窗口，重跑 capture
5. **搜索频率限制**：并发 4、间隔 120ms，不要开太大
6. **写接口**：`POST /luna/pc/me/playlist/media/append|delete`，body `{playlist_id, media:[{id,type:"track"}]}`；新歌插到列表最前
7. **写回后行数会变**：后续核验用写回前的备份 `soda-playlist-backup-before-apply.json` 做行号映射
