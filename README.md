# workflows

各仓库共用的 GitHub Actions 可复用工作流。

## Codex PR 审查

`.github/workflows/codex-pr-review.yml`：默认在 PR 打开、重新打开或转为 ready 时，用 [openai/codex-action](https://github.com/openai/codex-action) 让 Codex 审查这个 PR 引入的改动，然后以 GitHub review 的形式发回 PR。能定位到 diff 行的问题发成行内评论，定位不到的写在 review 正文里。

### 接入仓库

个人账号没有账号级 secret，每个仓库都要单独配置，使用 [`scripts/setup-repo.sh`](scripts/setup-repo.sh) 配置并发起接入 PR。

1. 一次性：把 secret 的值写进本机文件（不进任何仓库），每行 `名字=值`，只有 `OPENAI_API_KEY` 必填，其余见下一节：

   ```sh
   mkdir -p ~/.config/codex-pr-review
   install -m 600 /dev/null ~/.config/codex-pr-review/secrets.env
   $EDITOR ~/.config/codex-pr-review/secrets.env
   ```

   ```sh
   OPENAI_API_KEY=sk-...
   RESPONSES_API_ENDPOINT=http://100.x.y.z:8080/v1/responses
   TS_OAUTH_CLIENT_ID=...
   TS_AUDIENCE=...
   ```

2. 接入：

   ```sh
   scripts/setup-repo.sh <仓库名>...   # 指定仓库
   scripts/setup-repo.sh --all         # 所有未归档、非 fork 的仓库
   ```

   建议先加 `-n` 预览。脚本先检查默认分支和接入分支，再启用不可变 OIDC subject、补齐缺少的 secret。默认分支缺少工作流时，从默认分支创建 `ci/codex-pr-review`，提交 [调用模板](templates/codex-pr-review.yml) 并发起 PR。已有接入分支时跳过未完成的接入，先核实该分支和 PR，尤其是上次运行中断的情况。已接入时保留现有工作流，只有指定 `--rotate-secrets` 才会覆盖已有密钥。

3. 检查 PR 的权限和 CI 后合并，删除接入分支。如果仓库已有官方应用审查，在 PR 中启用 `prefer-native-review`。日常 PR 合进其他长期分支（如 `dev`）时，另开 PR 同步调用文件。私有仓库的运行消耗账号的 Actions 分钟数。

### 改用 OpenAI 兼容网关（如 sub2api）

不直接调 api.openai.com 时，再设一个 secret：

| Secret | 值 |
|---|---|
| `OPENAI_API_KEY` | 网关签发的 key（建议给 CI 单独建一个，便于限额和吊销） |
| `RESPONSES_API_ENDPOINT` | 网关的完整 Responses 地址，如 `http://100.x.y.z:8080/v1/responses` |

网关只在 tailnet 里可达时，runner 要先临时加入 tailnet。工作流用 Tailscale 的 workload identity federation（GitHub OIDC），不存长期密钥：

1. Tailscale 策略里加 `tag:ci`，并只放行它访问网关端口：

   ```jsonc
   "tagOwners": { "tag:ci": ["autogroup:admin"] },
   "grants": [
     { "src": ["tag:ci"], "dst": ["100.x.y.z"], "ip": ["tcp:8080"] }
   ]
   ```

2. 在 Tailscale 管理后台 Trust credentials 新建 OpenID Connect 凭据：Issuer 选 GitHub，Subject 填 `repo:godisabug@<账号 ID>/*:pull_request`，scope 选 `auth_keys`（可写），标签 `tag:ci`。

   这是 GitHub 的不可变 OIDC subject 格式，带账号和仓库的数字 ID，仓库或账号改名后也不会被冒用。2026-07-15 之后新建的仓库强制使用它；更早的仓库要先启用（`setup-repo.sh` 会自动做）：

   ```sh
   gh api -X PUT repos/godisabug/<仓库>/actions/oidc/customization/sub \
     --input - <<<'{"use_default":true,"use_immutable_subject":true}'
   ```

   格式不匹配时，"Connect to Tailscale" 这一步会报 `token exchange failed with status 403`。不要用 `repo:godisabug*` 这类通配同时匹配新旧两种格式：它也会匹配 `godisabug2` 这类别人能注册的账号。

3. 把凭据的 Client ID 和 Audience 设为 secret `TS_OAUTH_CLIENT_ID`、`TS_AUDIENCE`。

runner 以临时节点加入，不接受 tailnet DNS，任务结束后退出。工作流会在调用 Codex 前先探测网关；连不上时直接失败并给出提示，不会让 Codex 反复重试。调用方模板里的 `id-token: write` 就是给这一步用的，没配 Tailscale 时不会被用到。

### 会审查什么、不审查什么

- 只看 `base...head` 这一段改动，只报会导致实际故障的问题（错误行为、崩溃、数据丢失、安全、竞态、契约破坏等），不报风格和偏好。仓库里 `AGENTS.md`、`CLAUDE.md` 写明的约定除外。
- 优先级 P0–P3，默认发出 P0–P2，P3 只在正文里报个数。
- 以下情况跳过：草稿 PR、来自 fork 的 PR（fork 拿不到 secret）、机器人开的 PR（如 Dependabot）、打了 `no-codex-review` 标签的 PR。
- 调用模板把常规推送留给 CI。合并前确认最新提交的必需检查通过，按现有代码核实本轮意见，一次处理确认的缺陷与回归测试。只有改动范围实质变化、需要重新审查时，才把 PR 转为草稿再标记为 ready。
- 调用模型前与发布前都向 GitHub 核对 PR 仍然开放、非草稿、没有跳过标签，目标分支和提交没有变化。同一个 PR 的同一提交已有本工作流发布的审查时跳过。审查页脚注明对应提交。审查期间有新推送时，旧结果会被丢弃，新提交仍跑 CI，只有下次明确触发审查才会有新的模型结论。
- 无效或空的模型输出会使审查任务失败，不把原文发送到 PR。找不到行号时把意见放在正文里，GitHub 拒绝行内评论时也这样处理。

### 可选参数

| 参数 | 默认 | 说明 |
|---|---|---|
| `model` | `gpt-6.2-sol` | Codex 模型；传空字符串用 Codex CLI 默认 |
| `effort` | `high` | 推理强度：none / minimal / low / medium / high / xhigh；传空字符串用模型默认（可能是 none，审查质量差） |
| `language` | 简体中文 | 审查内容的语言 |
| `max-priority` | 2 | 发出 P0 到该优先级的问题 |
| `prefer-native-review` | false | 已启用 Codex GitHub 应用自动审查的仓库可设为 true，避免同一提交再调用模型 |
| `review-bots` | false | 也审查机器人 PR；Dependabot 触发的运行读的是 Dependabot secrets，还要在那里再配一份 key |
| `extra-instructions` | 空 | 追加给本仓库的审查要求 |

开启 `prefer-native-review` 后，首次运行立即检查官方应用的登记记录，找不到时逐步延长查询间隔，累计最多等待 160 秒。即使应用只在结束时写入结果，也能识别。每次查询都会核对 PR 是否仍可审查，手动重跑和发评论前不等待。只认 Codex 应用自身的 v1 摘要和同一提交的完整 SHA。应用已完成或最近 15 分钟内仍在运行时跳过重复审查。超过等待时间仍无结果、摘要格式改变或应用报错时，共享工作流仍可独立审查。共享模型调用限时 12 分钟，超时会明确失败。应用接手后如果失败，可在失败状态写回后重跑原工作流。跳过只说明这次未调用共享模型，不代表审查通过。

更长期的规则建议写进仓库的 `AGENTS.md`，Codex 会自动读取。

### 安全

- 只有对仓库有写权限的人触发的运行才会调用 Codex（codex-action 自带检查）。
- Codex 采用 `:read-only` 与 `drop-sudo`。审查任务只读代码和 PR，允许用 OIDC 加入临时网络。独立的评论任务只拿 `pull-requests: write`，不检出或执行仓库代码。
- 提示词里明确 PR 标题、描述、代码都是不可信数据，但提示注入无法完全杜绝，所以 review 只作参考，不作为合并门禁。
- 本仓库是公开的，里面没有任何密钥；别人调用时用的是他们自己的 secret。

### 费用

按配置的模型服务用量计费。已接入的仓库需检查调用文件的 `types`，移除 `synchronize` 才会停止逐次推送审查。改动大的 PR 读的代码多，花费也高。不想审的 PR 打 `no-codex-review` 标签。

### 版本

每次发布打一个 `v1.x.y` 标签，并把浮动标签 `v1` 移到同一提交；输入、输出或行为有破坏性变化时发 `v2`。

调用方二选一，按该仓库引用其他 action 的惯例：

- `@v1`：自动跟随 v1 的更新。
- `@<完整提交 SHA> # v1.x.y`：固定到审过的版本，共享工作流的改动要在调用方仓库里升级才生效。用 Dependabot 的 `github-actions` 生态就会自动提升级 PR。

工作流里用到的第三方 action 都固定到提交 SHA，由本仓库的 Dependabot 每月提 PR 更新。

## 工作流静态检查

在 Linux x64 上检出仓库后，可调用 `lint-workflows`。使用 `actionlint` 检查表达式、事件和脚本，使用 `zizmor` 离线检查中高风险问题。两个工具从官方发布页下载，校验 SHA-256 后再运行。更新版本时要一起核对摘要。调用方只需 `contents: read` 权限。

```yaml
- uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
  with:
    persist-credentials: false
- uses: godisabug/workflows/lint-workflows@<完整提交 SHA>
```

## 开发

```sh
node --test test/*.test.mjs
```

测试直接执行工作流里的 github-script，模拟 GitHub API 的返回。CI 还检查工作流、调用模板和安装脚本。升级 Codex 时同时核对 Action、CLI 与 Responses API 代理的兼容性。
