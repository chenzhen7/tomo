# 图生视频后端与插件

先运行 `<py> <skill>/scripts/i2v.py check` 查看本机已配置哪些官方后端与代理状态。

| 后端 ID | 厂商 / 模型系列 | 密钥环境变量 | Base URL 环境变量（中转/多区域） | 默认模型 | 备注 |
|---|---|---|---|---|---|
| `minimax` | MiniMax 海螺（Hailuo） | `MINIMAX_API_KEY` | `MINIMAX_BASE_URL` | `MiniMax-H3` | **提醒：对纯色背景适配较弱，经常出现背景变化**；语音阶段若已配 `MINIMAX_API_KEY` 可直接复用；新协议支持首尾帧闭环、768P/2K；`--model MiniMax-Hailuo-2.3` 可切回旧模型；海外默认可设 `https://api.minimax.io` |
| `wan` | 阿里云百炼 通义万相 | `DASHSCOPE_API_KEY` | `DASHSCOPE_BASE_URL` | `wan3.0-video` | 新协议 `media` 支持首尾帧、480P/720P/1080P、2–30 秒；`--model` 可切 `wan2.7-i2v-2026-04-25` / `wan2.6-i2v` / `wan2.6-i2v-flash` 等；业务空间专属域名用 `DASHSCOPE_BASE_URL` 指定，新加坡区可设 `https://dashscope-intl.aliyuncs.com` |
| `kling` | 可灵 Kling AI | `KLING_ACCESS_KEY` + `KLING_SECRET_KEY`（或 `KLING_API_KEY`） | `KLING_BASE_URL` | `kling-4.0` | 新协议支持首尾帧、720p/1080p/4k、3–30 秒；`--model` 可切 `kling-4.0-flash` / `kling-2.6` / 旧版 `kling-v2-6`；新协议 `--resolution` 取 `480p`/`720p`/`1080p`/`4k`（旧模型为 `std`/`pro`） |
| `veo` | Google Gemini Veo | `GEMINI_API_KEY` | `GEMINI_BASE_URL` | `veo-3.1-generate-preview` | 画幅固定原生 `9:16` / `16:9`（`1:1`/`3:4` 铺 `9:16` 居中幕布，`4:3` 铺 `16:9` 居中幕布，转码时做越界检测与裁切）；支持官方代理或中转 |

**默认模型可覆盖**：表内默认模型均为各后端当前旗舰，仅在不传 `--model` 时生效；用户要求换模型或省成本时直接加 `--model <模型ID>` 即可，不要改脚本。
**统一中转环境变量**：所有后端均按 `--base-url` ＞ 厂商专属 `*_BASE_URL` ＞ 通用 `I2V_BASE_URL`（或 `TOMO_I2V_BASE_URL`）＞ 官方默认地址的顺序解析，末尾是否带 `/v1`、`/api/v1`、`/v2` 或 `/v1beta` 都会自动规整。

选定逻辑（不静默替用户决定付费后端）：
- **提示词语言**：若选定中国厂商后端（`minimax` / `wan` / `kling`），将提示词翻译为中文后再生成；海外后端（如 `veo`）使用英文。
- **MiniMax 注意事项**：若用户选择 `minimax`，生成前先提醒用户其对纯色背景的适配不是很好，经常会出现背景变化的情况。
- 仅有 1 家已配置 Key → 告知默认模型后直接使用；
- 有多家已配置 Key → 列出可用后端与默认档位，由用户指定一家（默认模型如需切换则加 `--model`）；
- 一家都没有 → 列出 4 家的官方申请地址（由 `i2v.py check` 输出 `keyHint`）与环境变量设置命令，等待用户配置；若用户自带现成绿幕/透明视频，直接跳到外部视频转码步骤。

## 扩展其他图生视频 API

先判断接入方式，**不要直接编辑已安装 skill 目录里的 `scripts/i2v_providers.py`**（该目录随 tomo 更新整目录覆盖，手改会在下次更新丢失）：

- **仅换模型或换中转域名，协议不变** → 不改代码：用 `--model <模型ID>`、`--base-url <地址>` 或 `I2V_BASE_URL` 即可。
- **新厂商或接口协议不同** → 在用户插件目录新增一个 `.py` 文件（默认 `~/.tomo/i2v-providers/`，可用环境变量 `TOMO_I2V_PROVIDERS_DIR` 指定；该目录在 skill 目录之外，更新不会覆盖，各 Agent 共用）。插件文件可 `from i2v_providers import I2VProvider, I2VRequest, register_provider, http_json, encode_image_base64`（脚本运行时会自动把 `scripts/` 加入 `sys.path`）。

插件骨架：

```python
from i2v_providers import I2VProvider, I2VRequest, register_provider, http_json

@register_provider
class MyVendorI2VProvider(I2VProvider):
    id = "myvendor"                # 与内置同名则覆盖内置后端
    label = "MyVendor"
    env_keys = ("MYVENDOR_API_KEY",)
    base_env = "MYVENDOR_BASE_URL"
    default_base = "https://api.myvendor.example"
    default_model = "current-flagship-model"   # 当前旗舰，可用 --model 覆盖
    default_duration = 5
    default_resolution = "720P"

    def submit(self, req: I2VRequest, base_url: str) -> str:
        ...  # 返回 task_id

    def poll_once(self, task_id: str, base_url: str):
        ...  # 返回 (state, video_ref, err)，state ∈ {"pending", "succeeded", "failed"}
```

- 若不同模型走不同协议，再覆盖 `poll_once_for(task_id, base_url, model)` / `supports_negative_prompt_for(model)`；如下载需二次鉴权再覆盖 `resolve_download(ref, base_url)`。
- 轮询超时、网络瞬时抖动重试、代理读取与原子下载均由基类统一处理。
- `i2v.py check` 会输出 `providersDir`、`pluginErrors`（插件加载失败原因）与每个后端的 `pluginFile`，接入后先运行 check 确认插件已加载。
