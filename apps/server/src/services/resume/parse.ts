/**
 * 简历文件解析：PDF / DOCX / MD / TXT → 纯文本 → LLM 抽结构化字段。
 *
 * 两个原则：
 * 1. 只抽文件里真实存在的信息，抽不到就留空（宁可让用户补，也不编造）；
 * 2. 解析失败要能说清原因（扫描版 PDF、老 .doc、加密文件）。
 */

import { PDFParse } from 'pdf-parse';
import type { ResumeDraft } from '@gap/shared';
import { resumeDraftSchema } from '@gap/shared';
import mammoth from 'mammoth';
import type { Db } from '../../db/client';
import { badRequest, upstreamError } from '../../lib/errors';
import { chatJson } from '../llm/client';
import { getLlmSettings } from '../settings/store';

/** pdf-parse v2：类式 API，用完要 destroy 释放 worker。 */
async function pdfToText(buffer: Buffer): Promise<string> {
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const result = await parser.getText();
    return result.text;
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}

/** 文件大小上限：base64 后会膨胀 4/3，控制在 10MB 请求体内。 */
const MAX_FILE_BYTES = 6 * 1024 * 1024;

/** 喂给模型的最大字符数（再长会显著推高成本且收益很小）。 */
const MAX_TEXT_CHARS = 12_000;

/** 解析 prompt：只做抽取，不做润色，避免编造经历。 */
const SYSTEM_PROMPT = `你是简历信息抽取器。从用户给的简历原文中抽出结构化字段，只输出 JSON：

{
  "name": "姓名",
  "years": 工作年限（整数，按工作经历起止估算；应届生填 0）,
  "degree": "最高学历（大专/本科/硕士/博士，取一个）",
  "school": "学校名",
  "major": "专业",
  "city": "期望城市或现居城市",
  "phone": "手机号",
  "email": "邮箱",
  "expectedSalary": "期望薪资（原文，如 10-14K）",
  "skills": ["技能关键词，8-20 个，用原文写法"],
  "summaryMd": "300 字以内的自我介绍（Markdown），只基于原文事实",
  "works": [
    { "company": "公司名", "role": "岗位", "period": "起止时间", "highlights": ["负责什么、做成什么，一行一条"] }
  ],
  "projects": [
    { "name": "项目名", "role": "角色", "period": "起止时间", "highlights": ["做了什么、结果如何，一行一条"] }
  ],
  "links": ["GitHub / 博客 / 作品集链接"],
  "certificates": ["证书，如 CET4、软考中级"]
}

规则：
- 「工作经验 / 实习经历」标题下的每一段都放进 works，一段都不能漏；「项目经历」标题下的放进 projects。
- 同一家公司同一时间段既有岗位又有项目时：岗位写进 works（公司 + 岗位 + 起止时间 + 职责/模块要点），项目单独写进 projects（项目名 + 角色 + 时间 + 技术点），不要合并。
- works 的 highlights 要保留原文要点（含技术栈、平台名、模块名），不要只写一句概括；每段至少 2 条。
- 原文没有的字段：字符串给空串、数组给空数组、years 给 null，不要猜。
- 不要编造公司、项目、数字。
- 只输出 JSON，不要代码块与解释。`;

/** 从文件里抽文本。 */
export async function extractResumeText(filename: string, buffer: Buffer): Promise<string> {
  if (buffer.length === 0) throw badRequest('文件是空的');
  if (buffer.length > MAX_FILE_BYTES) throw badRequest('文件超过 6MB，请压缩后再传');

  const lower = filename.toLowerCase();

  if (lower.endsWith('.pdf')) {
    try {
      return await pdfToText(buffer);
    } catch (error) {
      throw badRequest(
        `PDF 解析失败（可能是加密或扫描件）：${error instanceof Error ? error.message : '未知原因'}`,
      );
    }
  }

  if (lower.endsWith('.docx')) {
    try {
      const result = await mammoth.extractRawText({ buffer });
      return result.value;
    } catch (error) {
      throw badRequest(
        `DOCX 解析失败：${error instanceof Error ? error.message : '未知原因'}`,
      );
    }
  }

  if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.txt')) {
    return buffer.toString('utf8');
  }

  throw badRequest('只支持 PDF / DOCX / MD / TXT；老的 .doc 请先另存为 PDF');
}

/** 剥掉可能的代码块围栏。 */
function stripFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
}

/** 解析模型输出为草稿；失败抛错（上层决定是否重试）。 */
function parseDraft(raw: string): ResumeDraft {
  let json: unknown;
  try {
    json = JSON.parse(stripFence(raw));
  } catch {
    throw new Error('输出不是合法 JSON');
  }

  const result = resumeDraftSchema.safeParse(json);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new Error(`字段 ${first?.path.join('.') || '(root)'} 不符合要求：${first?.message ?? '格式错误'}`);
  }

  return result.data;
}

/**
 * 文件 → 结构化简历草稿。
 *
 * 解析失败会带着错误信息重试一次；仍失败则把错误抛给前端，由用户手动填。
 */
export async function parseResumeFile(
  db: Db,
  filename: string,
  buffer: Buffer,
): Promise<ResumeDraft> {
  const text = (await extractResumeText(filename, buffer)).trim();

  if (text.length < 30) {
    throw badRequest('文件里没读到有效文字（扫描版 PDF 需要先做 OCR）');
  }

  const settings = getLlmSettings(db);
  const messages = [
    { role: 'system' as const, content: SYSTEM_PROMPT },
    {
      role: 'user' as const,
      content: `文件名：${filename}\n\n简历原文：\n${text.slice(0, MAX_TEXT_CHARS)}`,
    },
  ];

  const first = await chatJson(settings, messages);

  try {
    return parseDraft(first.content);
  } catch (error) {
    const reason = error instanceof Error ? error.message : '格式错误';
    const second = await chatJson(settings, [
      ...messages,
      { role: 'assistant' as const, content: first.content },
      { role: 'user' as const, content: `上次输出不符合要求：${reason}。请只输出 JSON 对象。` },
    ]);

    try {
      return parseDraft(second.content);
    } catch (secondError) {
      throw upstreamError(
        `简历解析失败：${secondError instanceof Error ? secondError.message : '模型输出无法解析'}`,
      );
    }
  }
}
