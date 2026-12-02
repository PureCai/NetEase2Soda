# NetEase2Soda

汽水音乐歌单修复 skill：对照网易云源歌单，找回汽水变灰/缺失歌曲的可播版本；可选备份后写回歌单；用歌词指纹区分「同曲不同版本」和「换错歌」。

## 包含文件

| 文件 | 作用 |
|---|---|
| `SKILL.md` | 流程文档、判定规则、踩坑记录 |
| `config.json` | 路径/屏幕布局/搜索参数 |
| `install.ps1` | 安装到 `%USERPROFILE%\.dsh\skills\` |
| `setup.ps1` | `-Action find` 定位两端客户端；`-Action cookies` 导出汽水登录态（写回用） |
| `capture.ps1` | 截图汽水歌单 / 对任意目录做 Windows OCR |
| `repair.py` | Python 流水线入口（extract / pages / soda-list / diff / report / apply-plan / lyric-entries / classify / calibrate） |
| `soda.cjs` | 汽水 API（search / playlists / detail / appendmedia / deletemedia / deleteplaylist / applyplan / lyrics） |

## 安装

把本仓库放进 DSH 技能目录即可：

```powershell
git clone https://github.com/PureCai/NetEase2Soda.git "$env:USERPROFILE\.dsh\skills\qishui-playlist-repair"
```

或运行 `install.ps1`。

## 使用

流程和命令见 `SKILL.md`。简要：

1. `setup.ps1 -Action find -WriteConfig` 自动填路径；
2. `capture.ps1` 截图汽水歌单 + OCR；
3. `repair.py` 各步骤对比网易云源并搜可播替代；
4. 如需写回歌单：`setup.ps1 -Action cookies` → `repair.py apply-plan` → `soda.cjs applyplan`。

## 前提

- Windows 10/11，已登录汽水音乐 PC 客户端和网易云音乐 PC 客户端
- Python 3（Pillow、openpyxl）
- Node.js 22+（用到 `node:sqlite`）

## 说明

- 默认只读；写回歌单需用户明确同意，并且先备份。
- 仓库不包含任何用户歌单数据、截图或结果文件（xlsx 等）。
