---
slug: desktop-todo
name: 桌面待办
summary: 把 Markdown 待办清单固定在 Windows 桌面上，勾选、拖动和备注都在原地完成。
date: 2026-11-15
stack: [Tauri 2, Rust, WebView2, Markdown]
shots:
  - src: ./shot-1.webp
    alt: 「桌面待办」窗口的「开始使用」引导清单：标题栏写着 test，条目排成一列，前两项已勾选。
repo: https://github.com/zwxdogs/desktop-todo
---

待办清单最怕的不是记不下来，而是记下来之后看不见。桌面便签、浏览器标签页、手机应用都要求先打开一个窗口，而「打开窗口」这个动作本身，往往比待办更容易被忘掉。

所以想做一个一直贴在桌面上的清单：不切换、不唤起，眼睛扫过去就能勾。数据存成 Markdown 文件，因为待办不值得被锁进某个应用的数据库；哪怕这个工具以后不维护了，文件还在，任何编辑器都能打开。

用 Tauri 2 把界面打包成 Windows 可执行文件，界面交给系统的 WebView2 渲染；清单模式、拖动排序、详情面板和托盘主题色都围绕「少一次点击」来取舍。
