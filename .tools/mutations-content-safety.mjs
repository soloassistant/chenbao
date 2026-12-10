// 变异用例：内容安全共享模块 + 入口接线（harness: .tools/verify-content-safety.mjs）
// 规则：锚点必须唯一；每个变异都必须让门禁变红；恢复后必须 restored_green。
export default [
  {
    label: '删掉暴力违法类的检查（漏一类）',
    file: 'src/contentSafety/index.ts',
    from: '  const illegal = illegalHit(s);\n  if (illegal) found.push(illegal);',
    to: '  /* MUT: illegal rule removed */',
    cmd: 'node .tools/verify-content-safety.mjs'
  },
  {
    label: '反馈通道不再把 block 降级为 warn（举报被挡死）',
    file: 'src/contentSafety/index.ts',
    from: "    surface === 'feedback' && h.action === 'block' ? { ...h, action: 'warn' as ContentAction } : h",
    to: '    h /* MUT: feedback downgrade removed */',
    cmd: 'node .tools/verify-content-safety.mjs'
  },
  {
    label: '归一化不再去零宽字符（可绕过）',
    file: 'src/contentSafety/index.ts',
    from: "    .replace(/[\\u200b-\\u200f\\u202a-\\u202e\\ufeff]/g, '')",
    to: "    .replace(/x/g, 'x') /* MUT */",
    cmd: 'node .tools/verify-content-safety.mjs'
  },
  {
    label: '成人词不再放行医学/性教育语境（误杀）',
    file: 'src/contentSafety/index.ts',
    from: '    if (MEDICAL_EDUCATION.test(text) || NEWS_HISTORY.test(text) || REPORTING.test(text) || artSafe) {\n      return undefined;\n    }',
    to: '    /* MUT: medical/education allow removed */',
    cmd: 'node .tools/verify-content-safety.mjs'
  },
  {
    label: '社区发帖入口被短路（写了却没调）',
    file: 'src/pages/learnCommunity/index.tsx',
    from: "    const ok = await guardUserText(body, 'community', uiLang, {\n      keepLabel: uiLang === 'zh' ? '仍然发布' : 'Post anyway'\n    });",
    to: '    const ok = true; /* MUT */',
    cmd: 'node .tools/verify-content-safety.mjs'
  },
  {
    label: '保险箱导入跳过内容筛查（C01 旁路复活）',
    file: 'src/pages/prefs/index.tsx',
    from: '    const screened = screenVaultContent(accepted);',
    to: '    const screened = { values: accepted, dropped: [] }; /* MUT */',
    cmd: 'node .tools/verify-content-safety.mjs'
  },
  {
    label: '课堂课程目标入口被短路',
    file: 'src/classroom/js/app.js',
    from: "  if (!guardClassroomText(goalText, '学习目标')) return;",
    to: '  /* MUT: classroom goal guard removed */',
    cmd: 'node .tools/verify-content-safety.mjs'
  },
  {
    label: '保险箱不再剔除违规学习昵称',
    file: 'src/utils/vaultContentGuard.ts',
    from: '      delete out.learnNickname;',
    to: '      void 0; /* MUT */',
    cmd: 'node .tools/verify-content-safety.mjs'
  }
];
