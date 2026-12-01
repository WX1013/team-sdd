# iframe 契约

设计器、填报页、流程状态页是三个页面，前缀分别来自 `getAioUrl` 的 `accessUrlAdmin` 与 `accessUrlUser`。已知地址形态如下，实际域名、前缀及路由拼接以当前 `getAioUrl` 和平台版本为准。

| 页面 | 地址形态 |
| --- | --- |
| 设计 | `{accessUrlAdmin}design?formParams={formParams}&id={bizId}` |
| 填报 / 详情 | `{accessUrlUser}formRender?formParams={formParams}` |
| 流程状态 | `{accessUrlUser}workflowStatus?formParams={formParams}` |

`formParams` 是 Base64 后的 JSON，不是加密。敏感字段仍由后端校验。

## 编码

文档存在两套示例，设计必须指定一套并用中文、空格、加号做往返：

- Boot 后端已落地：`URLEncoder.encode(Base64(UTF-8 JSON))`。已有 Boot 设计链接和协议 Java 示例使用这套。
- 文档前端示例：`btoa(encodeURIComponent(JSON.stringify(params)))`。

同一链接只使用一套。Java 与浏览器各自生成的链接要能被对应页面打开。

## 设计页参数

设计器从编码后的 `formParams.id` 读取服务 bizId。已知部署的外层 query 同时携带 id 用于链接兼容，补齐内部参数后再排查鉴权和类型问题。`type` 取值 `form`、`process`、`both`，决定可见设计视图。带表单流程可对同一 bizId 分别打开 `form` 和 `process`，或在部署支持时使用 `both`。独立服务组合分别传各自的 bizId。

常用显示参数：`showNavHeader=true`，`showNavHeaderBackBtn=false`，`showActionBarCancelBtn=false`，`readonly=false`。

事件：

| 事件 | 方向 | 处理 |
| --- | --- | --- |
| `IFRAME_READY` | 子 → 父 | 回复 `SET_ORIGIN`，payload 为 `{ origin: window.origin }` |
| `SET_ORIGIN` | 父 → 子 | 告知子页面回传目标 origin；父页面仍自行校验事件来源 |
| `FORM_ENGINE_SAVE` | 子 → 父 | 核验 payload 成功标记后记录表单已保存 |
| `PROCESS_ENGINE_SAVE` | 子 → 父 | 核验 payload 后记录流程已保存，是否同时部署按版本确认 |
| `PROCESS_ENGINE_PUBLISH` | 子 → 父 | 部署提供该事件时记录发布成功，再核对启用状态 |
| `DESIGN_BACK` | 子 → 父 | 用户取消或返回 |

协议的注意事项和正文对 origin 事件使用了不同名称。核对当前部署支持的握手方向、事件和参数，记录已生效的实际写法。

两个设计视图各自保存属于正常用法。流程引用表单字段时先保存表单，再核对流程条件和节点字段权限。启用由平台确认定义可用，再切换应用有效版本。仅有保存按钮的部署应验证保存后的事件和服务状态，按实际契约触发或提供启用与重试入口。若只能收到保存事件且未满足启用前提，页面保留草稿状态及具体原因。

## 填报页参数

| 参数 | 要求 |
| --- | --- |
| `bizId` | 服务 id，字符串 |
| `servicesType` | 开放表单用 `form`，开放流程/表单用 `process` |
| `bizInstanceId` | 回显或更新已有实例时传递 |
| `eventStatus` | 流程页使用。`submitted` 我提交的，`pending` 待我处理，`processed` 我已处理，`cc` 抄送。默认 `submitted` |
| `isReadonly` | 详情为 `true` |
| `hide` | 由父页面提供提交按钮时为 `true`，隐藏 iframe 自带提交/取消 |
| `userNo` | 查看人与所属人不同、默认值要显示所属人时传递所属人工号 |

宿主控制业务提交的接入方案中，由父页面提供提交按钮。用户提交时父页发送 `GET_FORM_DATA`，收到 `REPORT_FORM_DATA` 后，按实际约定的 payload 层级校验 `status` 并提取表单 `data`，再交给本系统后端，由后端调用一站式提交。同时隐藏 iframe 原生提交，避免绕过宿主业务校验。若需求选择平台直接提交，另行确认本地业务关联和回调/回查流程，不能复用宿主提交的完成判定。

事件：

| 事件 | 方向 | 处理 |
| --- | --- | --- |
| `IFRAME_READY` | 子 → 父 | 回复 `SET_ORIGIN` |
| `GET_FORM_DATA` | 父 → 子 | 仅在就绪后发送 |
| `REPORT_FORM_DATA` | 子 → 父 | 核验 payload.status 与数据结构后读取 payload.data |
| `EXCEPTION_REPORT` | 子 → 父 | 初始化未完成时请求数据会触发，向用户提示并允许重试 |
| `IFRAME_HEIGHT` | 子 → 父 | 核验有限正数后调整高度，已知 payload.data，旧实现也有 payload.height |

协议示例的流程状态页将服务实例 ID 放在 `formParams.id`，具体使用哪种实例标识按部署核验。按实际配置处理 `IFRAME_READY` 和 `SET_ORIGIN`。自行渲染时间线时，节点状态取自流程动态接口。

## 通信实现

校验 `event.origin` 与 `event.source`。在 iframe 导航前注册监听，验证就绪事件后回复 `SET_ORIGIN`。请求表单数据时关联当前 iframe 和本次动作，防止迟到或重复响应触发重复提交。组件销毁时移除监听，并释放实际采用的通信实例与待处理请求。加载超时、重复消息、空数据要有可见结果。

消息 targetOrigin 使用已核验的 iframe 源站。GET_FORM_DATA 无请求关联 ID 时，每个 frame 同一时间只允许一个取值请求。请求超时后标记旧请求失效，重建 iframe 并等新 frame 就绪后再重试。校验 event.source 时只接受新 frame 的窗口，避免旧响应被下一次取值接收。接入协议没有提供的事件、重置和回填方法不能自行编造。

## 元数据、附件与历史回显

平台返回的定义可能包含加密/不透明内容，不能要求它天然符合本地表单 schema，也不能把渲染问题直接归因于缺少解密密钥。原生 iframe 接入时先验证实际渲染和取值。`componentHead` 可提供字段 value、label 和 children，用于字段映射或历史摘要，不能据此推断类型、必填和全部校验规则，也不能把“表头非空”通用化为所有服务可启用的条件。

固定业务校验依赖稳定字段键或显式绑定，标签可能改名或重复。原生表单负责其普通字段交互校验，服务端仍校验业务必要字段、范围、状态和材料规则。历史定义、字段映射和提交值按轮次保存，不能用当前定义解释所有旧单据。

附件可能嵌套在子表单、数组或对象中。用真实 payload 核对文件名、状态、ID、url/fileUrl 及所属字段；可见文件名不能证明上传已完成或提交值含有效附件。校验、入库、详情和下载复用相同解析方式并兼容已支持的历史结构。不要仅凭递归发现任意 URL 就将它认作某类必需材料。

相对文件路径按平台实际文件前缀解析，文件服务源站可能不同于 API 网关。核对前缀中的子路径、鉴权、URL 有效期及重定向。服务端读取限制可信文件源及重定向目标，token 仅发往约定的接收源。业务附件访问仍校验单据归属。文件暂不可达时区分配置、鉴权、过期和文件不存在，避免一律提示重新上传。

## 高度与登录

填报/详情接收高度时保留合适的初始高度并限制异常值。有的引擎上报高度包含 iframe 视口，过大的初始最小高度会让短表单无法收缩。用短表单、长表单及 PC/H5 验证，不把设计器固定画布高度复用到只读/填报页，也不在没有测量协议时推测跨域 DOM 高度。

检查 iframe 实际地址是否跳到登录页、当前域 Cookie、同站策略及网关代理。单独打开正常不能证明嵌入通信正常。开发代理可按现有工程选择 Vite 或 nginx，保持页面资源/API、query、hash 和参数完整，并同步通信源校验；不在通用 Skill 固定域名、端口、代理路径或关闭浏览器安全策略。
