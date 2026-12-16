# DSH 会话管理插件

这个插件提供两项能力：

- 当会话需要创建或保存代码、文档等文件时，Agent 会调用 `prepare_session_folder`，在当前 DSH 工作区根目录下创建或复用 `session-<会话ID>-<短哈希>` 子文件夹。工作目录仍是工作区根目录；系统提示要求把新生成的文件写入返回的子文件夹。纯聊天不会创建目录。
- 在会话侧边栏的「…」菜单中选择「永久删除会话…」，再点击确认；或使用 `/sessions` 查看会话完整 ID，再在另一条会话中运行 `/delete-session <会话ID> DELETE`。永久删除仅适用于**已停止且未加载**的会话。插件使用持久化后端报告的实际日志路径定位会话目录，持有会话写入句柄后删除日志代文件和临时文件，并保留 POSIX 后端要求稳定存在的 `session.lock` 文件。成功删除后会 detach 工作区成员并清除置顶/归档状态；搜索索引会在后续查询时按缺失日志自动协调。

## 当前限制

- 活动或已加载的会话不会被强删。当前 DSH 没有向插件公开的 Agent 卸载/关闭接口；直接删除其日志会与仍持有的写入句柄冲突。使用侧栏按钮时，必须先打开另一条会话，再打开目标会话的「…」菜单删除它。
- 删除命令只支持当前安装的 JSONL 会话持久化后端。未知后端会拒绝删除，不会猜测存储路径。
- 删除会话只删 DSH 会话日志，不删工作区文件。为避免会话中保存的代码一起丢失，相关子文件夹会保留。
- 会话目录中的 POSIX `session.lock` 作为稳定锁文件保留；其中日志和临时数据会删除，后端的会话列表不再将它识别为会话。
- 会话附件由 DSH 单独管理，本插件不删除可能被其他会话引用的共享附件。

## 从 DSH 市场安装

本仓库会提供公开市场索引：

`https://raw.githubusercontent.com/18maofei/dsh-session-manager/main/index.json`

在 DSH 中启用可选的 **Plugin market** bundle，然后进入 **Plugins → Discover → Add index source**，添加上述 URL；搜索 **DSH session manager** 并安装。其他用户也可以在 **Plugins → Add plugin** 中直接选择 GitHub 仓库 `https://github.com/18maofei/dsh-session-manager`。

## 本地安装与使用

1. 在 DSH 的 **Plugins → Add plugin** 中选择此 `session-manager` 目录，或使用上面的市场索引。
2. 需要保存文件时，Agent 会按需调用 `prepare_session_folder`，并把新文件写入返回的子目录；工作目录保持为工作区根目录。
3. 在目标会话侧边栏打开「…」菜单，选择「永久删除会话…」，再点击确认。也可在另一条会话输入 `/sessions` 查询完整 ID，然后运行 `/delete-session <会话 ID> DELETE`。

## 发布兼容性

当前市场索引将插件限制为 DSH `0.2.2-rc.5`。删除只支持该版本的 JSONL 会话存储，且仅删除已停止、未加载的会话。仓库目前未声明开源许可证。
