import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { readdir, rm } from 'node:fs/promises'

export const inject = [
  'tools',
  'commands',
  'sessionPersistence',
  'sessionQuery',
  'sessions',
  'agents',
  'workspaceRegistry',
  'directoryPickerController',
  'systemPrompt',
]

const outputSchema = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    path: { type: 'string' },
    message: { type: 'string' },
  },
  required: ['ok', 'message'],
  additionalProperties: false,
}

function renderResult(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

function safeFolderName(sessionId) {
  const readable = sessionId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'session'
  const digest = createHash('sha256').update(sessionId).digest('hex').slice(0, 8)
  return `session-${readable}-${digest}`
}

function validateSessionId(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) {
    throw new Error('会话 ID 无效。')
  }
  return value
}

async function createOrResolveFolder(ctx, session) {
  const cwd = session.header.cwd
  if (!cwd) throw new Error('当前会话没有工作目录，无法在工作区下创建文件夹。')
  const workspace = await ctx.workspaceRegistry.resolveByPath(cwd)
  if (!workspace) throw new Error('当前工作目录没有关联到 DSH 工作区。')

  const name = safeFolderName(session.id)
  try {
    const path = await ctx.directoryPickerController.createDirectory(workspace.path, name)
    return { path, created: true, workspaceRoot: workspace.path }
  } catch (createError) {
    // Directory creation is idempotent for this session: reuse the exact child
    // folder if an earlier request already created it.
    const listing = await ctx.directoryPickerController.list(workspace.path, new AbortController().signal)
    const existing = listing.entries?.find(entry => entry.name === name)
    if (existing?.path) return { path: existing.path, created: false, workspaceRoot: workspace.path }
    throw createError
  }
}

async function permanentlyDeleteColdSession(ctx, rawSessionId) {
  const sessionId = validateSessionId(rawSessionId)
  if (ctx.sessions.get(sessionId) || ctx.agents.get(sessionId)) {
    throw new Error('此会话仍在运行或已加载。当前 DSH 没有供插件调用的既有 Agent 卸载接口；请先让它退出运行时，再删除。为避免写回或损坏记录，插件不会直接删除活动会话。')
  }

  const snapshot = await ctx.sessionPersistence.stat(sessionId)
  if (!snapshot) throw new Error(`找不到会话「${sessionId}」。`)
  if (snapshot.location?.kind !== 'jsonl' || !snapshot.location.path) {
    throw new Error('当前会话存储后端不是受支持的 JSONL 后端，未删除任何数据。')
  }
  let workspace
  if (snapshot.header.cwd) {
    try {
      workspace = await ctx.workspaceRegistry.resolveByPath(snapshot.header.cwd)
    } catch {
      workspace = ctx.workspaceRegistry.list().find(item => item.path === snapshot.header.cwd)
    }
  }
  const sessionDir = dirname(snapshot.location.path)

  // Opening a write handle claims the backend's writer slot and cross-process
  // lease. Keep it held while removing all session generations and temp files.
  const handle = await ctx.sessionPersistence.open(sessionId, 'write')
  let removalError
  try {
    if (ctx.sessions.get(sessionId) || ctx.agents.get(sessionId)) {
      throw new Error('删除期间会话已被加载；当前 DSH 没有供插件调用的 Agent 卸载接口，未继续删除。')
    }
    const entries = await readdir(sessionDir, { withFileTypes: true })
    for (const entry of entries) {
      // The backend deliberately retains this stable POSIX lock inode. Removing
      // it while a lease is held would break cross-process write exclusion.
      if (entry.name === 'session.lock') continue
      await rm(join(sessionDir, entry.name), { recursive: true, force: false })
    }
  } catch (error) {
    removalError = error
  }
  try {
    await handle.close()
  } catch (error) {
    removalError ??= error
  }
  if (removalError) throw removalError

  const cleanupWarnings = []
  try {
    if (workspace) await workspace.detachSession(sessionId)
  } catch (error) {
    cleanupWarnings.push(`工作区成员记录未能清除：${error instanceof Error ? error.message : String(error)}`)
  }
  for (const [label, cleanup] of [
    ['置顶状态', () => ctx.workspaceRegistry.unpinSession(sessionId)],
    ['归档状态', () => ctx.workspaceRegistry.unarchiveSession(sessionId)],
  ]) {
    try {
      await cleanup()
    } catch (error) {
      cleanupWarnings.push(`${label}未能清除：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // Session search owns a disposable derived index and reconciles missing
  // persistence records on its next observation. Notify the UI list now.
  ctx.emit('api-session/removed', sessionId)
  return { deleted: true, sessionId, cleanupWarnings }
}

export function apply(ctx) {
  ctx.effect(() => {
    const disposeFolderTool = ctx.tools.register({
      name: 'prepare_session_folder',
      description: '当用户要求创建或保存代码、文档等文件时调用。只在首次需要存文件时，在当前 DSH 工作区根目录下创建本会话专属子文件夹；返回目录路径。会话工作目录保持为工作区根目录。之后将本会话新生成的文件写入返回目录。纯聊天时不要调用。',
      parameters: {
        type: 'object',
        properties: {},
        required: [],
        additionalProperties: false,
      },
      output: { schema: outputSchema, render: renderResult },
      timeoutMs: 15_000,
      isConcurrencySafe: () => false,
      async execute(_args, exec) {
        const agent = exec.agent
        const session = agent && ctx.sessions.get(agent.id)
        if (!session) throw new Error('当前会话未加载，无法准备文件夹。')
        const result = await createOrResolveFolder(ctx, session)
        return {
          ok: true,
          path: result.path,
          message: result.created ? '已创建本会话文件夹；工作目录仍保持在工作区根目录。' : '已复用本会话文件夹；工作目录仍保持在工作区根目录。',
        }
      },
    })

    const disposeDeleteCommand = ctx.commands.register({
      name: 'delete-session',
      description: '永久删除一条已停止的会话及其 DSH 会话日志。需要输入完整会话 ID 和确认词 DELETE。工作区里的代码文件夹会保留。',
      input: { hint: '<会话 ID> DELETE' },
      recordInput: false,
      async handler(invocation) {
        const parts = invocation.rawInput.trim().split(/\s+/)
        if (parts.length !== 2 || parts[1] !== 'DELETE') {
          return { kind: 'error', text: '用法：/delete-session <会话 ID> DELETE' }
        }
        try {
          const result = await permanentlyDeleteColdSession(ctx, parts[0])
          const warning = result.cleanupWarnings.length > 0
            ? `\n注意：${result.cleanupWarnings.join('；')}`
            : ''
          return { kind: 'success', text: `已永久删除会话记录：${result.sessionId}${warning}` }
        } catch (error) {
          return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
        }
      },
    })

    const disposeListCommand = ctx.commands.register({
      name: 'sessions',
      description: '列出会话标题、完整 ID 以及是否仍处于加载状态。',
      recordInput: false,
      async handler(invocation) {
        try {
          const records = await ctx.sessionQuery.listSessions(invocation.signal)
          if (records.length === 0) return { kind: 'success', text: '没有找到会话。' }
          const titles = await ctx.sessionQuery.readTitleSnapshots(
            records.map(record => record.header.id),
            invocation.signal,
          )
          const titleById = new Map(titles.map(item => [
            item.sessionId,
            item.status === 'fulfilled' ? item.value.title?.title : undefined,
          ]))
          const lines = records.map(({ header }) => {
            const loaded = Boolean(ctx.sessions.get(header.id) || ctx.agents.get(header.id))
            const title = titleById.get(header.id) || '（无标题）'
            return `- ${title} | ${header.id} | ${loaded ? '已加载：暂不可删除' : '已停止：可删除'}`
          })
          return { kind: 'success', text: lines.join('\n') }
        } catch (error) {
          return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
        }
      },
    })

    const disposePrompt = ctx.systemPrompt.section({
      name: 'session-manager-files',
      order: 35,
      text: '当用户要求创建或保存代码、文档等文件时，先调用 prepare_session_folder 获取本会话专属目录，并将新生成的文件写入该目录。不要更改会话工作目录；它应继续指向工作区根目录。纯聊天无需创建文件夹。',
    })

    return () => {
      disposePrompt()
      disposeListCommand()
      disposeDeleteCommand()
      disposeFolderTool()
    }
  })
}
