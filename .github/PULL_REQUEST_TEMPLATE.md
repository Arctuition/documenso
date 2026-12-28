<!--
  We are no longer accepting external pull requests.

  Aside from a small group of trusted contributors we reach out to directly,
  new external PRs will usually be closed with a request to open an issue instead.
  This is a security decision. See https://documenso.com/blog/why-we-re-pausing-external-pull-requests

  If you're a trusted contributor or maintainer, continue below.
  Otherwise, please open a detailed issue: https://github.com/documenso/documenso/issues/new/choose
-->

<!--
小 PR 也要填写标为「必填」的三节。其余部分如不适用，请删除。
-->

## 改动摘要（必填）

<!-- 用一两句话说清哪个功能或流程发生了什么变化，让读者不看 diff 也能看懂。
     例如：签署人重新打开已完成的签署链接时，可以直接下载已签文件。 -->

参考链接：<!-- Jira / Sentry / Slack / plan / artifact / 配套 PR，没有就删整行 -->

## 为什么这样改（选填）

<!-- 补充理解改动所需的背景、关键决策和取舍。 -->

## Review 重点与风险（必填）

- **请重点看** <!-- 最容易出错的场景，具体到函数或分支。 -->
- **已知风险与局限** <!-- 可能受影响的场景、尚未确认的假设。没有就写「无」。 -->

## 验证（必填）

<!-- 写清怎么验证的、结果如何、还有什么没验证。修复 bug 时尽量对比修复前后的表现。
     涉及签署流程时，说明测试站上的签署结果。修改签署页面时也要说明手机上的验证情况。
     如有新增测试，每个测试用一句话说明它防止什么回归。 -->

## 部署与回滚（按需填写）

<!-- 涉及 migration、跨仓库部署顺序、对外契约变更或旧客户端兼容性时必填。 -->

- 部署顺序：
- 出问题怎么撤：<!-- revert 安全吗？有 migration 或客户已在依赖的契约吗？ -->

## Checklist

<!--- Please check the boxes that apply to this pull request. -->
<!--- You can add or remove items as needed. -->

- [ ] I have tested these changes locally and they work as expected.
- [ ] I have added/updated tests that prove the effectiveness of these changes.
- [ ] I have updated the documentation to reflect these changes, if applicable.
- [ ] I have followed the project's coding style guidelines.
- [ ] I have addressed the code review feedback from the previous submission, if applicable.
