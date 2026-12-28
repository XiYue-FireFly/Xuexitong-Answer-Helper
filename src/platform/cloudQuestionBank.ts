export interface CloudQuestionBankRepository {
  label: string;
  rawBaseUrl: string;
}

export const CLOUD_QUESTION_BANK_REPOSITORIES: Record<string, CloudQuestionBankRepository> = {
  github: {
    label: 'GitHub',
    rawBaseUrl: 'https://raw.githubusercontent.com/XiYue-FireFly/Xuexitong-Answer-Helper-Question-bank/main'
  },
  gitee: {
    label: 'Gitee',
    rawBaseUrl: 'https://gitee.com/SunandMoon-FireFly/xuexitong-answer-helper-question-bank/raw/main'
  }
};

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export async function listCloudQuestionBanks(source: string, fetcher: FetchLike = fetch) {
  const repo = CLOUD_QUESTION_BANK_REPOSITORIES[source] || CLOUD_QUESTION_BANK_REPOSITORIES.github;
  try {
    const response = await fetcher(`${repo.rawBaseUrl}/manifest.json`);
    if (!response.ok) throw new Error(`题库清单请求失败：HTTP ${response.status}`);
    const manifest = await response.json();
    return {
      success: true,
      source: repo.label,
      banks: Array.isArray(manifest?.banks) ? manifest.banks : [],
      updatedAt: manifest?.updatedAt
    };
  } catch (error: any) {
    return { success: false, error: error?.message || '读取云端题库失败。', banks: [] };
  }
}

export async function downloadCloudQuestionBank(
  payload: { source?: string; path?: string },
  fetcher: FetchLike = fetch
) {
  const repo = CLOUD_QUESTION_BANK_REPOSITORIES[payload?.source || 'github'] || CLOUD_QUESTION_BANK_REPOSITORIES.github;
  const bankPath = String(payload?.path || '').replace(/^\/+/, '');
  if (!/^banks\/[^/]+\.json$/i.test(bankPath)) return { success: false, error: '云端题库路径不合法。' };
  try {
    const response = await fetcher(`${repo.rawBaseUrl}/${bankPath}`);
    if (!response.ok) throw new Error(`题库下载失败：HTTP ${response.status}`);
    const parsed = await response.json();
    const entries = Array.isArray(parsed) ? parsed : parsed?.entries;
    if (!Array.isArray(entries)) throw new Error('云端题库格式不正确。');
    return { success: true, source: repo.label, entries, meta: parsed?.meta || null };
  } catch (error: any) {
    return { success: false, error: error?.message || '下载云端题库失败。' };
  }
}
