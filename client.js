window.__ModuleLoader__.load({
  id: '@local/dsh-session-manager',
  factory() {
    const plugin = {
      inject: ['contextMenus', 'sessions', 'uiWorkspace', 'locale'],
      apply(ctx) {
        const dictionaries = {
          en: {
            deleteSession: 'Delete session permanently…',
            confirmTitle: 'Permanently delete session “{title}”?',
            confirmAction: 'Delete permanently',
            deleted: 'Session “{title}” was permanently deleted.',
            selectAnother: 'Open a different session, then delete this one from its session menu.',
            unavailable: 'Could not start the delete command: no other session is open.',
            failed: 'Session deletion failed: {reason}',
          },
          zh: {
            deleteSession: '永久删除会话…',
            confirmTitle: '确定永久删除会话“{title}”吗？',
            confirmAction: '确认永久删除',
            deleted: '会话“{title}”已永久删除。',
            selectAnother: '请先打开另一条会话，再从目标会话菜单中删除它。',
            unavailable: '无法启动删除操作：当前没有打开其他会话。',
            failed: '删除会话失败：{reason}',
          },
        }
        for (const locale of ['ja', 'es', 'fr', 'de', 'ru', 'pt']) dictionaries[locale] = dictionaries.en
        ctx.locale.register('sessionManager', dictionaries)
        const t = ctx.locale.bind('sessionManager')

        ctx.effect(() => ctx.contextMenus.register({
          id: 'session-manager.delete-session',
          target: 'session',
          order: 550,
          observe: () => [ctx.locale],
          resolve: target => [{
            id: 'delete',
            label: t('deleteSession'),
            danger: true,
            separatorBefore: true,
            async run() {
              const title = target.displayTitle || target.sessionId
              ctx.contextMenus.notify(
                t('confirmTitle').replace('{title}', title),
                false,
                {
                  label: t('confirmAction'),
                  failureLabel: t('failed').replace('{reason}', 'unknown error'),
                  async run() {
                    try {
                      // uiWorkspace keeps the current main-view reference private;
                      // reading its runtime field avoids retaining the clicked Session.
                      const currentSessionId = ctx.uiWorkspace?.mainReference?.sessionId
                      if (!currentSessionId || currentSessionId === target.sessionId) {
                        ctx.contextMenus.notify(t(currentSessionId ? 'selectAnother' : 'unavailable'))
                        return
                      }
                      const result = await ctx.sessions.using(
                        currentSessionId,
                        { source: 'controllerOperation' },
                        reference => reference.binding.session.command(
                          `/delete-session ${target.sessionId} DELETE`,
                        ),
                      )
                      if (!result.ok) throw new Error(result.error.message)
                      if (!result.value?.matched) throw new Error('delete-session command was not available')
                      ctx.contextMenus.notify(t('deleted').replace('{title}', title), true)
                    } catch (error) {
                      const reason = error instanceof Error ? error.message : String(error)
                      ctx.contextMenus.notify(t('failed').replace('{reason}', reason))
                    }
                  },
                },
              )
            },
          }],
        }), 'session manager: delete menu action')
      },
    }
    return plugin
  },
})
