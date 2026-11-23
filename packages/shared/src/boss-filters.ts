/**
 * BOSS 搜索条件的编码表。
 *
 * 搜索接口要的是 code（`salary=405`），不是显示名（`10-20K`）；
 * 这些码与 BOSS 页面下拉框逐项对齐，前端展示用 label、请求用 value。
 */

/** 单个筛选项。 */
export interface FilterOption {
  value: string;
  label: string;
}

/** 求职类型。 */
export const BOSS_JOB_TYPES: readonly FilterOption[] = [
  { value: '1901', label: '全职' },
  { value: '1903', label: '兼职' },
];

/** 薪资档位。 */
export const BOSS_SALARIES: readonly FilterOption[] = [
  { value: '402', label: '3K以下' },
  { value: '403', label: '3-5K' },
  { value: '404', label: '5-10K' },
  { value: '405', label: '10-20K' },
  { value: '406', label: '20-50K' },
  { value: '407', label: '50K以上' },
];

/** 经验要求。 */
export const BOSS_EXPERIENCES: readonly FilterOption[] = [
  { value: '108', label: '在校生' },
  { value: '102', label: '应届生' },
  { value: '101', label: '经验不限' },
  { value: '103', label: '1年以内' },
  { value: '104', label: '1-3年' },
  { value: '105', label: '3-5年' },
  { value: '106', label: '5-10年' },
  { value: '107', label: '10年以上' },
];

/** 学历要求。 */
export const BOSS_DEGREES: readonly FilterOption[] = [
  { value: '202', label: '大专' },
  { value: '203', label: '本科' },
  { value: '204', label: '硕士' },
  { value: '205', label: '博士' },
];

/** 公司规模。 */
export const BOSS_SCALES: readonly FilterOption[] = [
  { value: '301', label: '0-20人' },
  { value: '302', label: '20-99人' },
  { value: '303', label: '100-499人' },
  { value: '304', label: '500-999人' },
  { value: '305', label: '1000-9999人' },
  { value: '306', label: '10000人以上' },
];

/** 公司行业（常用子集，够前端下拉用；完整树在 BOSS 行业接口里）。 */
export const BOSS_INDUSTRIES: readonly FilterOption[] = [
  { value: '100020', label: '互联网' },
  { value: '100001', label: '电子商务' },
  { value: '100021', label: '计算机软件' },
  { value: '100028', label: '人工智能' },
  { value: '100029', label: '云计算' },
  { value: '100005', label: '大数据' },
  { value: '100002', label: '游戏' },
  { value: '100015', label: '企业服务' },
  { value: '100023', label: '计算机服务' },
  { value: '100016', label: '信息安全' },
  { value: '100030', label: '物联网' },
  { value: '100017', label: '新零售' },
  { value: '100012', label: '在线教育' },
  { value: '100003', label: '社交网络与媒体' },
  { value: '100006', label: '医疗健康' },
  { value: '100004', label: '广告营销' },
];
