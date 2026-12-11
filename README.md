# pdf-feishu-cli

基于 [lark-cli](https://github.com/larksuite/cli) 的飞书发票附件迁移工具。它通过交互式向导，在飞书电子表格（Sheets）和飞书多维表格（Base）之间迁移发票信息与 PDF 附件。

## 功能

- Sheet → Base：读取电子表格单元格中的一个或多个附件，为每一行创建或复用一条 Base 记录，并将附件依次上传到同一条记录。
- Base → Sheet：读取 Base 附件字段，将附件下载到本地，并把附件文件名清单及普通字段写入 Sheet。
- 交互式选择工作表、数据表、附件列、附件字段和普通字段映射。
- 支持 `dry-run` 预览，默认不直接写入。
- 支持断点续传。中途失败后使用相同参数重新运行，可跳过已完成的记录和附件。
- 单元格内多个附件会保持在同一条目标记录中。

> [!IMPORTANT]
> 飞书目前未通过开放接口提供“将 PDF 写为 Sheet 单元格原生附件”的能力。因此 Base → Sheet 模式会把 PDF 下载到本地，并在 Sheet 中写入附件文件名清单，不会生成 Sheet 原生附件控件。

## 环境要求

- Node.js 18 或更高版本
- lark-cli 1.0.97（本版已验证；需支持 `sheets +workbook-info` / `+cells-get` / `+cells-set`）
- 可访问源 Sheet 和目标 Base 的飞书账号
- macOS、Linux 或 Windows（命令示例使用 macOS/Linux Shell）

## 安装

### 1. 安装 lark-cli

```bash
npm install -g @larksuite/cli
```

### 2. 初始化并授权

```bash
lark-cli config init --new
lark-cli auth login --domain sheets,docs,drive,base
```

按照终端提示在浏览器中完成飞书授权。迁移个人云空间中的文件时建议使用用户身份，工具默认传递 `--as user`。

### 3. 下载本工具

```bash
git clone https://github.com/Zaccai53/pdf-feishu-cli.git
cd pdf-feishu-cli
npm install
```

本项目没有第三方运行时依赖，`npm install` 主要用于建立标准的 Node.js 项目环境。

## 快速开始：Sheet → Base

只需要提供两个 URL：

```bash
node src/migrate-invoice-attachments.js \
  --sheet-url "https://example.feishu.cn/sheets/shtxxxx" \
  --base-url "https://example.feishu.cn/base/basxxxx"
```

向导会依次询问：

1. 源工作表
2. 表头范围、数据开始行和结束行
3. 源附件列
4. 目标 Base 数据表
5. 目标附件字段
6. 普通字段映射
7. 是否执行真实迁移

选择附件列时可以输入编号或列字母，例如 `11` 或 `K`。

默认选择“不执行真实迁移”时，工具只输出预览，不会创建记录或上传附件。确认预览正确后，再次运行并在最后确认执行。

显式传入 `--dry-run` 时始终只预览，包括需要向导补齐参数的情况；它优先于 `--yes`，向导也不会再次询问是否真实执行。

## 完整参数模式

适合固定配置或自动化运行：

```bash
node src/migrate-invoice-attachments.js \
  --sheet-url "https://example.feishu.cn/sheets/shtxxxx" \
  --sheet-id "sheetId" \
  --range "A2:K100" \
  --attachment-col "K" \
  --base-token "baseToken" \
  --table-id "tblxxxx" \
  --base-attachment-field "发票文件" \
  --title-field "标题" \
  --field-map '{"A":"项目类型","B":"项目","I":"发票金额"}' \
  --dry-run
```

去掉 `--dry-run` 后才会执行真实迁移。

从 0.1.16 起，完整参数模式和向导均支持 `--base-url`，不必另行提取 Base token；可解析的 Sheet／Base URL 会统一使用其资源 token。URL 只接受绝对 HTTP(S) 地址，支持 `/sheets/<token>`、`/base/<token>` 及原有 token 查询参数。

同一资源同时提供 URL 和 token 时，两者必须一致；不一致或无法核对的组合会在调用 `lark-cli`、创建检查点或下载目录之前停止。无法从链接直接取得 token 的 Sheet URL 仍可单独交给 `lark-cli` 处理，不保证 CLI 能解析任意链接。显式 `--sheet-id`、`--table-id` 仍可覆盖 URL 查询参数中的默认子表选择。

默认检查点文件名保持原有规则，升级不会因本次解析修复改用新文件。续传仍须保持原参数；若切换 URL／token 表示或更改 URL 文本，请明确用 `--state-file` 指向已核对的原检查点，而不要删除原进度或依赖自动发现旧文件。

### 迁移到已有 Base 记录

如果源 Sheet 某一列保存了目标 Base 的 `record_id`，可跳过创建记录：

ID 列可以是读取范围的第一列，包括绝对列字母（如 `A`）、范围内从 1 开始的编号（如 `1`），或非 A 起始范围的第一列。此模式不要求普通字段映射或兜底标题；有附件的行缺少 ID 时会停止，不会改为新建记录。

```bash
node src/migrate-invoice-attachments.js \
  --sheet-url "https://example.feishu.cn/sheets/shtxxxx" \
  --sheet-id "sheetId" \
  --range "A2:L100" \
  --attachment-col "K" \
  --record-id-col "L" \
  --base-token "baseToken" \
  --table-id "tblxxxx" \
  --base-attachment-field "发票文件"
```

## 反向迁移：Base → Sheet

```bash
node src/migrate-invoice-attachments.js \
  --direction base-to-sheet \
  --base-url "https://example.feishu.cn/base/basxxxx" \
  --sheet-url "https://example.feishu.cn/sheets/shtxxxx"
```

向导会让你选择源 Base 数据表、附件字段、目标工作表、目标附件清单列和普通字段映射。

附件默认下载到 `./base-attachments-export/`，也可以用 `--download-dir` 指定其他目录：

```bash
node src/migrate-invoice-attachments.js \
  --direction base-to-sheet \
  --base-url "https://example.feishu.cn/base/basxxxx" \
  --sheet-url "https://example.feishu.cn/sheets/shtxxxx" \
  --download-dir "./invoice-export"
```

反向读取分页时，按本页实际返回的记录数继续，直到 `has_more=false`；不足 200 条但仍有后续记录的短页不会漏掉下一段数据。支持带输出包装和直接返回的 JSON 矩阵。返回格式无法识别、记录 ID 缺失或重复、未结束的空页，或返回的源版本号在分页间变化时，会在下载与 Sheet 写入之前停止。

### 反向源字段解析（0.1.17）

当前 `lark-cli --format json` 的矩阵同时提供字段名与 `field_id_list`。反向附件字段和普通字段映射可使用名称或 ID；工具先解析实际列，再生成计划，不会把“用 ID 找不到名称键”当成空值写回。字段名与另一列 ID 冲突、所选名称不唯一或所选字段缺失时会停止；列顺序变化仍按解析后的列读取。

矩阵每行的单元格数必须与列定义一致；提供的字段 ID／类型元数据也必须完整且一致，附件列的声明类型须为 `attachment`。被忽略的请求字段、异常记录字段结构，以及本次分页读取中所选列的名称、ID 或类型变化，均在创建检查点、下载或写入之前停止。明确的 `null`、空字符串、`false`、`0` 和空附件数组仍按正常值处理。此检查使用记录响应自带的元数据，不新增字段列表权限要求；旧对象式输出继续支持直接字段键，提供列元数据时也可解析名称／ID，没有元数据时不猜测两者的对应关系。

默认检查点命名与恢复摘要规则未改变，原本正确的名称映射任务可以继续续传。**旧版以 ID 运行而写入空值的任务需要核对：** 新版预览会显示修正后的计划；计划改变时保留旧检查点并停止，不会自动补写已完成单元格或把旧进度认作已修复。先检查已下载附件和 Sheet 内容，再决定经核对的新任务范围或恢复方式，不要直接删除进度重跑。

反向 `--dry-run` 会展示所有将写入的记录及单元格，包括没有附件、但仍会迁移普通字段和写入空附件清单的记录；不会只展示含附件的部分。

字段映射会先检查再生成迁移计划：正向的多个源列不能重复指定同一个 Base 字段，普通映射和兜底标题不能使用附件字段，源列必须位于声明范围内；反向的普通字段不能共用目标列，也不能占用附件清单列。目标 Sheet 列只接受列字母，会去除首尾空白并统一为大写；开始行必须是正整数。映射必须是 JSON 对象，字段引用必须是非空字符串。上述映射错误在创建检查点、下载附件或远端写入前停止，预览也会报告错误。

交互向导会从后续选择中移除已分配的目标，反向向导同时保留附件清单列。正向的标题兜底仍可与已有标题映射共用字段，反向允许空的普通字段映射。正向迁移会先读取完整 Base 字段元数据，将名称和 ID 解析到同一物理字段；名称／ID 混用也不能重复占用普通目标或附件字段。实际创建记录和上传附件使用已解析的字段 ID，正向预览中的字段键也显示 ID。标题兜底可与标题映射使用不同引用而指向同一个字段，已映射的非空标题不会被兜底覆盖。

### 字段元数据与目标绑定（0.1.13）

正向迁移及两个交互向导按字段列表的 `total` 读取全部页面，`offset` 按实际返回数量推进。字段缺失、引用有歧义、附件字段类型错误、用于新建记录的已知只读字段、非文本标题兜底，以及不完整或异常的元数据会在创建记录、下载或写入前停止。交互向导不会把其他字段类型充当附件字段。已有记录上传模式不写普通字段，因此允许其未用于写入的只读普通字段；原有 `ignored_fields` 部分创建保护继续保留。

正向身份现在还需要 `base:field:read` 权限；权限失败沿用指定身份报错。只核对元数据中声明的字段和类型，不自动创建字段，不转换日期、选项、数字或其他 CellValue；业务值仍需符合 Base 类型要求。反向纯命令模式不新增字段预检，反向向导会读取完整字段列表。

**升级时核对旧进度：** 正向检查点新增所用字段 ID／类型绑定，字段被替换或类型改变时停止；无关字段变化不阻止恢复。0.1.12 及更早版本中带有旧恢复元数据的正向检查点无法证明旧字段身份，会保留原文件并停止，默认检查点路径也保持原规则，不会绕到新文件重复创建。先核对已创建记录及附件结果，再决定经过核对的新任务范围／检查点；不要直接删除旧检查点重跑。出现 `Migration parameters changed` 也可能表示字段绑定变化或旧版本升级；`--dry-run` 仍可查看新计划。字段分页并非服务端快照，远端仍可能在预检后改变，后续接口错误与部分创建检查仍然有效。

## 断点续传

真实迁移会自动把状态写入 `./.migration-state/`。状态文件记录 Sheet 行与 Base `record_id` 的对应关系、已成功上传或下载的附件 token，以及已完成写入的目标单元格。

中途失败后，用完全相同的参数重新运行即可继续。工具会复用已创建的记录，并跳过已完成的附件。

从 0.1.1 起，检查点同时绑定迁移参数与本次源数据计划（保存其 SHA-256 摘要，不额外复制普通字段正文）。字段值、附件、记录顺序或目标位置发生变化时，工具会在创建记录、下载、上传或写单元格之前停止，避免把旧进度套用到新数据上。

从 0.1.15 起，还会在恢复任何下载、上传或单元格写入前，核对整个计划的进度标记：完成标记必须是布尔值，上传回执必须属于原附件并包含文件名和确认时间，单元格回执必须对应原列与行。已完成条目不能缺少所需上传或单元格回执；已有记录模式的目标记录 ID 必须与源列一致。异常时报告 `Invalid resume progress` 并保留原检查点，不把字符串 `"false"`、任意真值或错行标记当成完成依据。请先核对远端实际结果，再人工修复或恢复可信检查点，不要直接删除检查点重跑。`--dry-run` 仍可查看当前迁移计划。

这属于本地检查点的结构与计划一致性校验，不验证远端已保存内容，也不能识别被改成另一份结构完整、参数仍匹配的伪造回执；操作已生效但未成功保存本地回执时，仍需人工核对。下载回执中的无效摘要或本地文件损坏继续按原逻辑重新下载，不自动重新写入已完成的单元格。

反向迁移会检查已导出的文件是否仍在，并核对长度和 SHA-256。文件丢失、变空或被修改时会重新下载；下载成功且文件非空后才替换本地文件、记录完成状态。检查点也以临时文件写入后原子替换，写入失败时保留上一份检查点。

正向迁移同样先下载到独立临时文件，并确认本次确实收到非空普通文件后，才替换缓存并上传。下载未生成文件、返回空文件或中途报错时，不会把同名旧缓存当成新附件上传，也不会覆盖原缓存或记录该附件已完成。

也可以显式指定状态文件：

```bash
node src/migrate-invoice-attachments.js \
  --sheet-url "https://example.feishu.cn/sheets/shtxxxx" \
  --base-url "https://example.feishu.cn/base/basxxxx" \
  --state-file "./migration-state.json"
```

> [!WARNING]
> 0.1.0 的非空旧检查点没有参数及源数据摘要，新版会保留它并停止迁移。遇到旧版本、参数变化或源数据变化的提示时，先核对已经创建的 Base 记录和写入的 Sheet 单元格，再决定新检查点与目标范围；直接删除旧检查点重跑可能重复创建或覆盖数据。空的旧检查点可以直接初始化。

创建记录返回 `ignored_fields` 时，表示部分普通字段被过滤，不能据此认为整行信息都已迁移。工具会保存已创建的记录 ID 与诊断，停止该行及后续迁移，不上传附件或标记完成。再次运行会继续保留并报告这一状态，避免重复建记录；请先核对目标记录和缺失字段，不要删除检查点后重跑创建。工具不会自动补写或放行这类部分结果。

交互向导的普通字段及兜底标题选择会排除明确只读的创建/更新时间、创建/更新人、自动编号、公式、查找引用及不支持类型；指定字段映射的命令行用法仍由真实接口结果确认。

## 参数参考

从 0.1.14 起，未知参数会在调用 `lark-cli`、创建检查点或下载目录之前报错。例如 `--dryrun true` 不会被静默忽略后执行迁移，`--record-id-column A` 不会变成新建记录；应分别使用 `--dry-run` 和 `--record-id-col A`。参数名称和值的大小写按下表使用；`--direction` 只接受 `sheet-to-base`、`base-to-sheet` 及原有别名 `reverse`，`--identity` 只接受 `user` 或 `bot`，未知值不回落到正向迁移。

正确参数的默认值、`--dry-run` 优先于 `--yes`、重复参数最后一次值生效等行为不变。值仍使用空格分隔，例如 `--identity bot`；布尔参数直接写 `--dry-run`，不带 `true`／`false`。字段映射、范围及恢复检查仍继续适用；参数校验不会核实所填远端地址是否为你预期的业务目标，也不会修正旧版本已执行的结果。

| 参数 | 说明 |
| --- | --- |
| `--direction` | `sheet-to-base`（默认）或 `base-to-sheet` |
| `--sheet-url` | Sheet URL |
| `--spreadsheet-token` | Sheet token，可替代 `--sheet-url` |
| `--base-url` | Base URL |
| `--base-token` | Base token，可替代 `--base-url` |
| `--sheet-id` | 工作表 ID |
| `--table-id` | Base 数据表 ID 或名称 |
| `--range` | 正向迁移数据范围，如 `A2:K100` |
| `--header-range` | 交互模式表头范围，默认 `A1:Z1` |
| `--attachment-col` | 正向迁移源附件列 |
| `--base-attachment-field` | Base 附件字段 ID 或名称 |
| `--field-map` | JSON 字段映射；正向为 Sheet 列到 Base 字段，反向为 Base 字段到 Sheet 列 |
| `--title-field` | 创建 Base 记录时使用的兜底标题字段 |
| `--title-template` | 标题模板，默认 `发票 {{row}}` |
| `--record-id-col` | 保存 Base `record_id` 的 Sheet 列 |
| `--sheet-start-row` | 反向迁移目标起始行，默认 `2` |
| `--sheet-attachment-col` | 反向迁移附件文件名清单列 |
| `--base-view-id` | 反向迁移可选 Base 视图 ID 或名称 |
| `--download-dir` | 反向迁移附件下载目录 |
| `--state-file` | 自定义断点文件 |
| `--temp-dir` | 正向迁移临时下载目录 |
| `--identity` | `user` 或 `bot`，默认 `user` |
| `--dry-run` | 只读取并预览，不执行写入 |
| `--yes` | 未指定 `--dry-run` 时，交互模式跳过最后的执行确认 |

查看内置帮助：

```bash
node src/migrate-invoice-attachments.js --help
```

## 常见问题

### 下载提示 `unsafe output path`

请升级到最新版本。本工具会在下载目录中执行 lark-cli，并向其传递相对路径，以符合 lark-cli 的安全限制。

### 下载返回 HTTP 404

通常是旧版本把附件文件名误识别为 token。当前版本读取附件对象中的 `fileToken` / `file_token`，以及新版 Sheets 富文本附件的 `attachment_token` / `attachment_name`，不从单元格批注或数据验证元数据寻找附件。升级后重新执行即可。

### 一个单元格有多个附件

工具会提取该单元格里的全部附件，并依次上传到同一条 Base 记录。日志会显示 `attachment 1/3`、`attachment 2/3` 等进度。

当前 `lark-cli base +record-upload-attachment` 已不支持 `--name`，附件显示名取自本地文件名。工具会在独立临时目录中使用清洗后的原文件名上传，不把行号缓存前缀带入附件名；同名附件分别处理，上传成功或失败后清理临时目录，原缓存保留。原名首尾空白会移除，空名或 `.`／`..` 使用 `attachment-N.pdf`。优先创建硬链接，文件系统不支持时复制已校验的缓存；上传仍按既有检查点恢复，不会重建已确认创建的记录。接口行为见[官方源码](https://github.com/larksuite/cli/blob/8c3fe096675f7acf8faa8638be10e6527e9ab2e8/shortcuts/base/record_upload_attachment.go#L222)。

若本地清理失败，已确认的上传状态仍先保存；重跑会跳过该附件，残留临时目录需按错误信息处理。

### 重跑会不会重复迁移

源数据与参数保持一致、并保留检查点时，工具会复用已确认创建的记录，跳过已确认的上传和单元格写入，并核验本地下载文件。检测到输入变化时会停止。删除状态文件意味着从头开始；远端操作报错、但无法确定是否已生效时，应先在飞书中核对结果。

正向和反向迁移会独占同一规范化检查点路径，另一进程使用该检查点时在写入前停止，输出持有进程的 PID、主机和开始时间；目录符号链接等路径别名也参与识别。`--dry-run` 仍可预览，不创建或解除占用。正常完成及处理到的错误都会释放 `<检查点路径>.lock` 目录。

强制终止或断电后，占用目录可能保留。先核对其中记录的主机和进程已结束，并检查远端结果，再手动移除错误中指示的 `.lock` 目录，使用原检查点恢复。工具不会自动删掉无法确认的占用；锁的范围是本地同一检查点路径。不要提交占用目录。

独立的正向任务共用 `--temp-dir` 时，上传副本直接来自各自唯一的刚下载文件，避免把另一任务的同名缓存作为本次附件上传。共享缓存路径保留最后写入的版本；若需要分别保留本地文件，可为各任务指定不同目录。

### 当前 Sheets CLI 接口（0.1.11）

正向读取和两个交互向导使用 `+workbook-info` / `+cells-get`；反向写入使用 `+cells-set --cells` 二维单元格对象。旧 `+info` / `+read` / `+write` 及 `--value-render-option` 已不适用于已验证的 lark-cli 1.0.97。

读取普通字段、记录 ID 和表头时提取单元格值或富文本显示文字，附件保留富文本 token 与文件名。按 `row_indices` / `col_indices` 对齐真实坐标；响应中的坐标重新排列不会把发票写到另一行。`--range` 可带与 `--sheet-id` 相同的 ID 前缀，传给 CLI 时移除前缀；两者冲突时停止。

若响应含 `has_more` / `truncated` / `is_truncated` 或 `complete:false`，实际读取范围小于指定数据范围，或行列坐标不完整，正向迁移会在创建记录与下载前停止。此版不自动续读 Sheets 字符截断结果；请核对实际表格边界并缩小数据范围。已有非空检查点的范围或源计划发生变化时，仍须按前述恢复规则核对目标，不要直接删除检查点重跑。交互表头允许因表格实际边界裁剪，且保留真实列字母。

每次反向写入单元格后，立即用同一身份回读，值及类型一致才写入完成检查点；空值使用显式空字符串，零和布尔值保持类型。回读失败、被截断或不一致时停止，该单元格不记为完成；已写入的远端数据不会自动回滚，重试前应核对目标。反向身份同时需要 Sheets 读写权限。延迟可见、公式或目标列转换可能使回读不一致，本版不自动忽略差异；已完成的旧检查点不会被批量重新验证。

上述接口检查基于官方源码、合成数据的实际 CLI `--dry-run` 及严格本地接口替身；未用真实业务表格执行写入，不代表验证了任意租户的权限、附件下载授权或服务端一致性时序。

### Base 附件下载（0.1.12）

反向模式使用 `base +record-download-attachment`，传入源 Base、Table、记录 ID 及单个 `--file-token`。该命令先读取记录附件元数据，再携带其中的 `extra_info` 下载文件；不能只凭通用下载命令的附件 token 假定 Base 下载授权完整。依据为[官方 Base 下载实现](https://github.com/larksuite/cli/blob/8c3fe096675f7acf8faa8638be10e6527e9ab2e8/shortcuts/base/record_upload_attachment.go#L332)。正向 Sheet 附件仍使用 `docs +media-download`。

每个附件仍先下载到该记录目录中的独立临时文件，下载结果非空并生成内容摘要后再替换目标并写检查点。只请求选定附件字段内的当前 token，不批量下载记录的其他附件。Base 元数据、权限或下载失败时停止，保留已有文件及进度；不自动切换身份或回退通用下载。

现有有效附件回执仍可跳过下载，损坏或缺失的本地文件通过同一记录的专用下载恢复。参数及源计划变化继续受原检查点约束。此项以官方源码、真实 CLI 合成 `--dry-run` 和严格替身验证，没有用真实业务附件验证租户权限。

### Base → Sheet 为什么不是原生附件

本工具的反向模式保存 PDF 到本地，并把附件文件名清单写入 Sheet；尚未实现 Sheets 原生附件上传。

### 权限不足

重新授权所需域：

```bash
lark-cli auth login --domain sheets,docs,drive,base
```

## 安全说明

- 不要提交 `.migration-state/`，其中可能包含记录 ID 和文件名。
- 不要提交导出的发票附件；发票通常包含敏感财务信息。
- 先使用 `dry-run` 确认数据范围和字段映射。
- 正向迁移会创建 Base 记录并上传附件，反向迁移会写入 Sheet 单元格。

## 开发

```bash
npm run check
```

检查包括两个源码文件的语法检查与断点续传回归测试。测试使用临时合成附件和独立的假 `lark-cli`，不会读取授权、访问真实飞书账号或写入真实表格。

正向创建记录使用 Base v3 的 `create_records` 字段对象数组。旧版 CLI 文档曾展示 `fields/rows`，官方后续[修正文档及工作流测试](https://github.com/larksuite/cli/commit/78bf126bb08f4bd800486c1007223819a6c4f30f)；CLI 会原样转发 JSON，不能依靠其本地解析或 dry-run 判断接口字段是否正确。回归中的创建接口替身会校验该结构，并记录实际创建字段与附件目标记录的对应关系。

## License

[MIT](LICENSE)
