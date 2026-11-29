# 活动带班目录

共建组织和场次工作台交换的合成人员、组关系及带班资料。

## 在本机读取资料

使用 Node.js 22 和 npm。没有第三方依赖。

```sh
npm ci --offline --no-audit
npm run sources
npm test
```

`npm run sources` 列出合成交换资料，后接文件名可查看完整内容。资料字段的含义见 [交换契约](exchange.md)。

## 运行带班权限服务

```sh
npm start                 # 加载 data/ 下的交换资料并监听 8080（PORT 可改）
node src/server.mjs       # 空状态启动，等目录更新与委任推送
```

角色在 [config/staff.json](config/staff.json) 配置：`sync`（目录同步网关）、`librarians`（书屋馆员）、`street`（街道）、`orgAdmins`（各组织管理员）。讲师身份来自目录里的人员登记——各组织各自负责人员标识，邮箱只是联系方式，登录用 `org + user`，同名人员在不同组织是不同身份。

### 接口一览

| 接口 | 角色 | 说明 |
| --- | --- | --- |
| `POST /v1/login` | 公开 | `{org, user}` → 令牌 |
| `POST /v1/directory/updates` | 网关 / 本组织管理员 | 推送目录更新（可批量） |
| `GET /v1/directory/status?org=…` | 本组织管理员等 | 同步到哪一版、归并片段收齐没有 |
| `POST /v1/sessions` | 馆员 | 建场次与实验计划 |
| `POST /v1/sessions/:sid/recognitions` | 街道 | 认可某组织的根组可带哪些实验 |
| `POST /v1/sessions/:sid/appointments` | 馆员 | 按场次委任/改派负责人，`seq` 大的取代小的 |
| `GET /v1/me/scope?session=…` | 登录身份 | 当前身份可准备、带班、报告的范围 |
| `POST /v1/sessions/:sid/experiments/:exp/prepare` | 讲师 | 按实验解锁课程材料 |
| `POST /v1/sessions/:sid/experiments/:exp/start` | 讲师 | 开始实验；他人在做则以当前资格接手 |
| `POST /v1/sessions/:sid/experiments/:exp/report` | 讲师 | 报告已开始的实验停在什么环节 |
| `POST /v1/sessions/:sid/release` | 讲师 | 发布全场次方案（须同一次有效委任覆盖整套实验） |
| `GET /v1/sessions/:sid/explain` | 登录身份 | 回查：谁领了哪项实验、哪些安排不能开始及原因 |

### 语义要点

- 目录更新按来源 `seq` 归并：乱序到达按 `seq` 排序生效；重复通知去重；同序号不同内容记冲突、先到为准。`remove` 是明确撤权，收到即生效；归并波次（`revision` + `part/total`）只用于汇报进度，未收齐的片段不产生删除推断。
- 小组成员按根组可达计算：关系环不能自我证成，也不会把环外人员带进来；有完整独立依据的委任不受环影响。
- 有效资格 = 当前委任含该实验 ∧ 本组织的街道认可覆盖 ∧ 当前在受认可小组内。认可只在本组织内查找，甲组织的培训资格借不到乙组织的委任上。
- 运行事实只追加不修改：报告永远归属提交时的身份，换组织后历史报告不归接班人。已开始的实验可由原身份报告进度，新的实操要由有当前资格的人接手。
- 被拦下的安排（如 release）只记录、不自动重开；迟到的目录重复和旧序号委任（记为 `stale`）都不能改变已定结论。
- 回查接口按角色裁剪（馆员全量、组织管理员看本组织、讲师看自己），任何视图都不输出小组名单。
