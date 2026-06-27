// 表单字段 name -> 中文标签 映射表
// 用途：后端 server.js 把前端采集到的扁平表单对象（key 为这里的 name）
//      转换成「中文标签: 值」的可读文本，再拼进 codex 的 prompt，
//      让模型拿到带语义标签的企业信息，而不是一堆英文 name。
// 说明：key 必须与 diagnosis-form.html 各控件的 name 属性逐字一致；
//      多选 checkbox（如 m2_customer_type / m5_systems 等）在后端会被解析成数组，
//      本表只负责名称到中文标签的映射，不关心值的形态。
module.exports = {
  // 模块一 企业基础信息
  m1_company: "企业名称",
  m1_industry: "所属行业",
  m1_scale: "企业规模",
  m1_location: "所在地",

  // 模块二 业务模式与客户类型
  m2_main_product: "主营产品",
  m2_core_business: "核心业务线",
  m2_customer_type: "客户类型(多选:B2B/B2C/B2G/混合模式)",
  m2_acquisition: "获客方式",
  m2_sales_channel: "销售渠道",
  m2_delivery: "交付方式",
  m2_online_offline: "线上线下比例",

  // 模块三 当前核心问题/痛点
  m3_top3: "当前最核心的Top3问题",
  m3_scope: "问题影响范围(多选)",
  m3_urgency: "问题紧急程度(单选:高/中/低)",
  m3_notes: "补充说明",

  // 模块四 组织与流程情况
  m4_departments: "关键部门",
  m4_headcount: "人员规模",
  m4_core_process: "核心业务流程",
  m4_collaboration: "部门协作方式",
  m4_flow_clarity: "当前流程是否清晰(单选)",

  // 模块五 已有系统与工具
  m5_systems: "企业现有系统(多选)",
  m5_systems_usage: "系统使用情况说明",
  m5_integration: "系统之间是否打通(单选)",

  // 模块六 数据情况
  m6_data_content: "数据内容",
  m6_data_location: "数据位置",
  m6_data_form: "数据形态(单选)",
  m6_data_quality: "数据质量",
  m6_data_freq: "数据更新频率",
  m6_data_access: "数据接入情况(单选)",
  m6_data_security: "数据安全要求",

  // 模块七 AI优先解决目标
  m7_goals_top5: "AI优先解决目标Top5",
  m7_goal_types: "目标类型(多选)",
  m7_expected: "期望效果",

  // 模块八 行业与竞争环境
  m8_industry: "企业所处行业",
  m8_segment: "细分赛道",
  m8_competitors: "主要竞争对手",
  m8_trends: "行业趋势",
  m8_pressure: "外部压力",

  // 模块九 近期重大变化
  m9_funding: "资金情况",
  m9_strategy: "战略调整",
  m9_scale_change: "业务收缩或扩张",
  m9_org_change: "组织调整",
  m9_new_product: "新产品发布",
  m9_policy: "政策变化",
  m9_other_change: "是否存在其他重大变化",

  // 模块十 诊断约束条件
  m10_budget: "预算范围",
  m10_timeline: "时间要求",
  m10_manpower: "可投入人力",
  m10_sys_auth: "系统权限(单选)",
  m10_data_auth: "数据权限(单选)",
  m10_compliance: "合规要求",
  m10_other_limit: "其他限制",
};
