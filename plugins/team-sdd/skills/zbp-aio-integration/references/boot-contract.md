# 一站式后端契约

## 服务组织与管理方式

协议定义开放表单、开放流程两类基础服务，用户端有四种用法。

| 用法 | 服务定义 | 典型提交和实例关联 |
| --- | --- | --- |
| 仅表单 | 一个开放表单 bizId | `submitBizOpenForm` 保存填报，关联表单服务实例 ID |
| 纯流程 | 一个无表单开放流程 bizId | `submitBizOpenFlow` 发起流程，关联流程服务实例 ID 和 processInstanceId |
| 带表单流程 | 一个带表单的开放流程 bizId | `submitBizOpenFlow` 携带表单数据。用同一服务绑定表单及流程版本，查询和回显使用各接口要求的实例标识 |
| 独立服务组合 | 表单和无表单流程各一个 bizId | 已有实现先保存表单，再发起流程。保存两类服务实例及流程实例的关联，按目标部署验证实际提交契约 |

需要表单字段路由或审批节点字段权限时，核对带表单流程是否直接满足。独立服务适用于分别复用或管理时。验证流程成功前表单已经保存的场景，先记录或找回已知表单实例，再处理未确认的流程发起。若流程发起已确认失败，恢复时复用表单实例或按业务规则补偿。若结果未知，先按关联键查回，避免重复创建表单和流程。平台协议的组合示例对调用次数有不同描述，采用单调用组合前需验证部署确实支持并能关联两个实例。

可在一站式后台预建、设计、启用服务，由业务系统校验归属后绑定已有 bizId。需要内嵌管理时再接入注册、设计、启停或版本克隆。核对权限平台应用和一站式数据源配置的 appNo 一致性。动态审批人与表单取数需要额外核对实际数据源、规则和数据范围。

## 客户端

Cloud 使用项目已兼容的 `org.zy.zbp:zbp-aio-api` 版本。按所需能力选用 `AioOpenBizApi` 管理定义和入口，`AioBizInstanceApi` 提交或读取表单实例，`AioOpenFlowApi` 提交、回查和审批流程。沿用 Cloud 框架的服务发现、鉴权上下文及响应类型。协议中的依赖版本和已废弃的访问链接接口只作历史参考，优先核实目标版本的服务入口能力。

### Boot HTTP

下文网关前缀 `/api/aio/openapi/` 是已有 Boot 部署形态。协议所列 Cloud Feign 路径通常是服务内相对路径，网关转发及方法按部署核对。

已知 Boot 接法复用权限平台配置 `zbp.authority.baseUrl`、`accessKey`、`accessSecret`，属性名与配置中心位置沿用目标仓库。签名参数按字典序拼为 `key=value&`，末尾追加 `access_secret=...`，取 MD5 大写；时间戳单位、nonce 规则及参与签名的字段按当前权限协议核对。已知实现签鉴权字段后再添加业务查询参数，不能自行改变签名范围。禁止业务参数覆盖鉴权字段。

每次请求把 `access_key`、`timestamp`、`nonce_str`、`sign` 放在查询参数。参考部署中存在 Nginx 丢弃带下划线鉴权头的情况。业务参数做 URL 编码。

已落地的 Boot 客户端还会转发当前用户 token，并去掉 `Bearer_` 前缀，头名称沿用项目里的 `BEARER_HEADER_KEY`。这是既有 Boot 实现的共同做法，接入时对照部署验签，不把完整 token 打进日志。

既有 Boot 实现的一站式响应以 `isSuccess=true` 为成功，失败文案在 `errorMsg`。文档示例和已知部署也使用 `state`、`code` 或 `success` 等封装，成功码可能有版本差异，按真实契约确定。设计记录已核实的成功、业务失败和鉴权失败结构，未取得样本的项目列为核对项。优先判断 HTTP 状态及明确失败字段；不得在一个字段明确失败时用另一个成功字段覆盖失败。

## 已落地的网关路径

已有 Boot 工程使用以下路径，目标部署仍需核对：

| 用途 | 路径 |
| --- | --- |
| 注册流程服务 | `POST /api/aio/openapi/createFlow` |
| 服务信息 | `GET /api/aio/openapi/getBizInfo` |
| 管理端/用户端 URL 前缀 | `GET /api/aio/openapi/getAioUrl` |
| 启用 | `POST /api/aio/openapi/enable` |
| 提交流程 | `POST /api/aio/openapi/bizOpenFlow/submit` |
| 再次发起 | `POST /api/aio/openapi/bizOpenFlow/restart` |
| 撤回 | `POST /api/aio/openapi/bizOpenFlow/recall` |
| 任务分页 | `POST /api/aio/openapi/bizOpenFlow/getBizTaskPage` |
| 任务详情 | `GET /api/aio/openapi/bizOpenFlow/getTaskDetail?flowTaskId=` |
| 批量同意 | `POST /api/aio/openapi/bizOpenFlow/taskAgreeBatch` |
| 批量拒绝 | `POST /api/aio/openapi/bizOpenFlow/taskRejectBatch` |
| 流程实例批量查询 | `POST /api/aio/openapi/getInstList` |
| 流程动态 | `GET /api/aio/openapi/bizOpenFlow/getWorkFlowDynamics` |
| 开放服务列表 | `GET /api/aio/openapi/getOpenBizList` |

协议还列出以下能力，按当前部署选择：

| 用途 | 路径 |
| --- | --- |
| 注册表单服务 | `POST /api/aio/openapi/createForm` |
| 停用 | `POST /api/aio/openapi/disable` |
| 提交或更新开放表单实例 | `POST /api/aio/openapi/bizOpenForm/submit` |
| 流程实例分页和详情 | `POST bizOpenFlow/getBizInstPage`、`GET bizOpenFlow/getBizInstDetail?processInstanceId=` |
| 按需查询抄送和可用操作 | `POST bizOpenFlow/getBizCcPage`、`GET bizOpenFlow/getTaskProps` |
| 单次或按人查询表单填报 | `GET getSingleData?bizInstanceId=`、`GET getMultiData?bizId=` |
| 克隆定义 | `POST cloneBiz`，核对表单及流程版本复制范围 |
| 单条同意 / 拒绝 / 驳回到发起人 | `POST /api/aio/openapi/bizOpenFlow/taskAgree`、`taskReject`、`rejectBack` |
| 按实例取表单数据 | 协议示例分别为 `GET /formPage` 和 `POST /instListByIdList` |
| 表单字段表头 | `GET /api/aio/openapi/componentHead?bizId=` |

已知实现使用 `createFlow` 创建带表单流程。表中未写网关前缀的接口是协议中的相对路径，使用前核对部署。批量取数的两份示例使用同一个 SDK 方法名，HTTP 路径不同。按目标部署核对路径、请求参数的传递方式和响应。

## 注册与启用

`createFlow` / `createForm` 请求体：

- `name`：必填，最长 100
- `appNo`：必填，与权限平台应用编号一致
- `description`：最长 500

参考代码兼容 `bizId` 和 `id`，文档注册返回值为 `bizId`。按实际响应选择字段，避免无依据地接受多种结构；前端接收的 ID 按字符串传递。已有 bizId 时只解析设计链接，不重复注册。

`enable` 请求体使用服务 id。带流程服务须满足平台的部署/发布前提，失败原因返回给配置人员。设计页可能只有保存，且保存同时部署流程，不能要求一定收到独立发布事件。调用成功后通过服务信息确认启用状态，本地版本激活另行保存。提交前检查可用性，自动启用是否符合管理意图由设计明确；纯表单服务按其自身启用条件核对。

`getAioUrl` 读取 `accessUrlAdmin`、`accessUrlUser`。使用平台返回的可用链接，或按其前缀拼接。核验源站、参数、管理权限和目标视图。

## 提交、查询与审批

流程提交 `BizOpenFlowSubmitDTO`：

- `bizId`
- `data`：iframe `REPORT_FORM_DATA` 拿到的填报内容；纯流程可为空对象
- `appParam`：筛选字段。全值匹配要求查询值与类型一致；模糊匹配使用 `字段名_like`，值必须是字符串
- `belongUserNo`：单据所属人

核实 appNo 在服务定义、请求或 appParam 中的归属，以及任务分页的筛选位置，按契约写入并真实验证按应用过滤。保存实例 id 与本地业务单关联。数据库事务不能原子回滚远程调用；远程成功而本地未确认时，使用实际提供的查回/幂等能力恢复，缺少该能力则保留结果未知并人工核对，不直接再提交一次。

代申请还需核对实际提交人字段和 token 的取值。已有参考实现使用 `submitUserNo` 传发起人，这是部署相关行为，给定 DTO 摘要未完整说明，需核对当前部署。仅设置 `belongUserNo` 不能证明发起人正确。

表单提交 `BizOpenFormSubmitDTO` 使用 `bizId`、`data`，按需传 `belongUserNo`、`bizInstanceId`、`operateType`（协议枚举为 1 新增，2 更新，3 详情）及 `sourceType`（1 PC，2 H5）。`save` 在已核实源码中控制外部应用数据源写入，开放表单提交本身只处理表单实例。编辑应回查原实例和归属，草稿和回显另按已验证契约实现。

流程状态包括 `pending`、`pass`、`notPass`、`recall`。按需求核验撤回资格、阶段和撤回后的业务状态。需要驳回重提时核验 `rejectBack` 的退回目标及 `restart` 的合法前置状态，终止后的新发起应继续关联本地原单。

审批请求 `FlowCompleteDTO`：`processInstanceId`、`taskId`、`comment`。操作前用任务分页或 `getTaskDetail` 确认该任务仍属于当前用户且为待处理。文档批量响应为 `R<?>`，未承诺逐项结果结构。核对实际响应，必要时回查各任务，向业务端提供可追踪的逐项结果；结果未知或部分失败不把整批记为成功。审批后回查流程和当前任务，覆盖自动跳过、自动结束。

任务查询中的实例筛选方式以当前 API 支持的字段为准。若使用 `appParam.processInstanceId`，先确认提交时有对应变量及类型一致；列表返回后再比对实例 ID。未证实过滤条件时不把返回首条任务当成目标任务。核对 page/size、分页返回层级与结束条件，读取所有必要页并复核归属，空页不能擅自解释为流程已结束。

## 任务字段与当前环节

核验 `getBizTaskPage`、`getTaskDetail` 与流程动态的职责。已知部署的任务对象有 `flowTaskId`、`assigneeId`、`taskStatus`、`taskComment`，节点名称和 nodeId 可以缺失；历史版本也有 `flowTaskName`。只适配已观察的字段，不凭空要求所有版本返回 taskName。

需要当前环节时读取 `getWorkFlowDynamics(processInstanceId).nodeStateList`，按实际 nodeType、nodeState 与 endTime 判断仍在处理的审批节点。已知样本为 `APPROVAL`、`pending`、endTime 为空。保留平台实际 nodeName，名称可能仅为“审批人”，不能由设计稿角色名推断。终态不沿用旧待办节点名。平台动态可能只返回一个当前节点，需核验并行场景覆盖度，不宣称一定完整。

流程动态未提供任务关联标识时，可按流程轮次保存当前环节用于列表，不能按数组顺序把节点名配给某条任务或处理人。任务权限仍依赖任务 ID、处理人、状态及流程归属。只有 `endTime` 能证明结束时，不能据此推断同意。缺失处理人的自动节点按平台事实展示，不伪造可操作任务。

列表优先批量读取已核验的本地快照。说明提交后、操作后、打开详情或定时补查的刷新机制与延迟。旧记录缺少环节时通过已授权同步补齐，不在每次列表查询中无限逐行调用远程接口。并发回查不得把终态倒退为在审，也不得覆盖新轮次。

## 参考实现取舍

- 参考工程的签名、实例回查与分页可复用，先检查是否包含 Mock 成功分支、凭证日志或项目角色编码。
- 注册、克隆、启用或提交可能有远程副作用，不能用普通 HTTP 重试器无条件重发。若克隆用于版本管理，核实是否连带定义和流程版本，以及在途实例是否固定旧版本。
- 回调须具备真实注册、签名、归属和重试契约。未具备时使用已有回查机制，不从参考回调代码推定平台保证。
- 动态审批人的数据可能依赖人员、部门、任职或自定义关系。关系表及学生/辅导员等业务关系由目标部署的数据源、同步任务和规则配置确定，不能从业务表名推断一站式会读取它。

## 证据来源与适用边界

上述路径与字段来自《应用对接一站式服务》《应用接入权限管理平台》的协议示例、已有 Boot 参考实现及接入排障中核验的平台行为。各能力的验证结果保存在消费项目工件，迁入新项目时重新核对版本和部署。成功读取某接口、查看平台源码或本地替身测试，均不能代表完整提交、审批、附件及恢复闭环已经验收。
