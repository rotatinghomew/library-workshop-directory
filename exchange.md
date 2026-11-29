# 交换契约

`directory` 中 org 对应 SCIM 服务来源。不透明成员 value 在来源内有意义，type 为 User 或 Group。每个来源的 seq 单调递增。覆盖记录里的 revision 是提供方目录修订，part 和 total 用于声明同一波归并包括哪些完整片段。迟到或重复的通知仍保留原来源序号。remove 是已知撤权，未在一个归并片段出现不代表被移除。
`workshops` 中 recognition 把同一组织的根组与具体实验活动关联。appointment 属于一场课程、一个组织和该组织的人员。experiments 列出受委任内容，工作台还保留旧组织开始或提交的实验事实。场次 release 操作面向整个计划，report 面向已实际开始的实验。
