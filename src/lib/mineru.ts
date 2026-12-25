import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { parseMarkdownTextToBook } from './docParsers';
import type { BookRecord, ChapterRecord } from './types';

interface BinaryTransferPluginInterface {
  putBase64(opts: { url: string; base64: string }): Promise<{ status: number; error?: string }>;
  getBase64(opts: { url: string }): Promise<{ status: number; base64?: string; error?: string }>;
}

const BinaryTransfer = registerPlugin<BinaryTransferPluginInterface>('BinaryTransfer');

const MINERU_MAX_PAGES_PER_FILE = 180; // Safe margin below MinerU's 200-page API limit

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode(...sub));
  }
  return btoa(parts.join(''));
}

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function mineruCreateBatch(
  token: string,
  fileNames: string[],
  modelVersion: 'vlm' | 'pipeline'
): Promise<{ batchId: string; uploadUrls: string[] }> {
  const payload = {
    files: fileNames.map((name, idx) => ({
      name,
      is_ocr: true,
      data_id: `chunk_${idx + 1}`,
    })),
    model_version: modelVersion,
    language: 'ch',
    enable_formula: true,
    enable_table: true,
  };

  let resJson: Record<string, unknown>;
  if (Capacitor.isNativePlatform()) {
    const resp = await CapacitorHttp.request({
      url: 'https://mineru.net/api/v4/file-urls/batch',
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      data: payload,
      connectTimeout: 30000,
      readTimeout: 60000,
    });
    if (resp.status < 200 || resp.status >= 300) {
      throw new Error(`MinerU 申请上传链接失败 (${resp.status})`);
    }
    resJson =
      typeof resp.data === 'string'
        ? (JSON.parse(resp.data) as Record<string, unknown>)
        : ((resp.data || {}) as Record<string, unknown>);
  } else {
    const resp = await fetch('/api/mineru/batch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-MinerU-Token': token,
      },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      throw new Error(`MinerU 申请上传链接失败 (${resp.status}): ${(await resp.text()).slice(0, 120)}`);
    }
    resJson = (await resp.json()) as Record<string, unknown>;
  }

  if (resJson.code !== 0) {
    throw new Error(`MinerU 错误 (${String(resJson.code)}): ${String(resJson.msg || '未知错误')}`);
  }
  const data = resJson.data as { batch_id: string; file_urls: string[] };
  return { batchId: data.batch_id, uploadUrls: data.file_urls };
}

async function mineruUploadBinary(uploadUrl: string, bytes: Uint8Array): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    const res = await BinaryTransfer.putBase64({
      url: uploadUrl,
      base64: uint8ToBase64(bytes),
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`文件上传至 MinerU 失败 (${res.status}): ${(res.error || '').slice(0, 120)}`);
    }
    return;
  }

  const resp = await fetch(`/api/mineru/upload?url=${encodeURIComponent(uploadUrl)}`, {
    method: 'PUT',
    body: new Uint8Array(bytes),
  });
  if (!resp.ok) {
    throw new Error(`文件上传至 MinerU 失败 (${resp.status}): ${(await resp.text()).slice(0, 120)}`);
  }
}

interface MinerUExtractItem {
  file_name: string;
  state: string;
  err_msg?: string;
  full_zip_url?: string;
  data_id?: string;
  extract_progress?: {
    extracted_pages?: number;
    total_pages?: number;
  };
}

async function mineruPollBatch(token: string, batchId: string): Promise<MinerUExtractItem[]> {
  let resJson: Record<string, unknown>;
  if (Capacitor.isNativePlatform()) {
    const resp = await CapacitorHttp.request({
      url: `https://mineru.net/api/v4/extract-results/batch/${encodeURIComponent(batchId)}`,
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      connectTimeout: 25000,
      readTimeout: 45000,
    });
    if (resp.status < 200 || resp.status >= 300) {
      throw new Error(`MinerU 轮询失败 (${resp.status})`);
    }
    resJson =
      typeof resp.data === 'string'
        ? (JSON.parse(resp.data) as Record<string, unknown>)
        : ((resp.data || {}) as Record<string, unknown>);
  } else {
    const resp = await fetch(`/api/mineru/result/${encodeURIComponent(batchId)}`, {
      headers: { 'X-MinerU-Token': token },
    });
    if (!resp.ok) {
      throw new Error(`MinerU 轮询失败 (${resp.status})`);
    }
    resJson = (await resp.json()) as Record<string, unknown>;
  }

  if (resJson.code !== 0) {
    throw new Error(`MinerU 状态异常 (${String(resJson.code)}): ${String(resJson.msg || '')}`);
  }
  const data = resJson.data as { extract_result?: MinerUExtractItem[] };
  return data.extract_result || [];
}

async function mineruDownloadZip(zipUrl: string): Promise<Uint8Array> {
  if (Capacitor.isNativePlatform()) {
    const res = await BinaryTransfer.getBase64({ url: zipUrl });
    if (res.status < 200 || res.status >= 300 || !res.base64) {
      throw new Error(`下载 MinerU 解析包失败 (${res.status})`);
    }
    return base64ToUint8(res.base64);
  }

  const resp = await fetch(`/api/mineru/download?url=${encodeURIComponent(zipUrl)}`);
  if (!resp.ok) {
    throw new Error(`下载 MinerU 解析包失败 (${resp.status})`);
  }
  return new Uint8Array(await resp.arrayBuffer());
}

/**
 * Full end-to-end MinerU v4 cloud PDF parser:
 *  - Auto-splits PDFs > 180 pages into clean chunks via pdf-lib
 *  - Uploads chunks via OSS presigned PUT (no Content-Type)
 *  - Polls progress until done
 *  - Extracts full.md from each result zip & builds LexiRead chapters
 */
export async function parsePdfViaMinerU(
  file: File,
  token: string,
  options: {
    modelVersion?: 'vlm' | 'pipeline';
    chunkChars?: number;
    signal?: AbortSignal;
    onProgress?: (msg: string) => void;
  } = {}
): Promise<{ book: BookRecord; chapters: ChapterRecord[]; markdownText: string }> {
  const cleanToken = token.trim();
  if (!cleanToken) {
    throw new Error('请先在设置中填写 MinerU API Token');
  }

  const onProgress = options.onProgress;
  const modelVersion = options.modelVersion || 'vlm';
  const rawBytes = new Uint8Array(await file.arrayBuffer());
  const baseName = file.name.replace(/\.pdf$/i, '');

  // Check page count and auto-split if > 180 pages
  const chunks: { name: string; bytes: Uint8Array }[] = [];
  onProgress?.('正在检查 PDF 页数…');
  try {
    const srcPdf = await PDFDocument.load(rawBytes, { ignoreEncryption: true });
    const totalPages = srcPdf.getPageCount();
    if (totalPages > MINERU_MAX_PAGES_PER_FILE) {
      const partCount = Math.ceil(totalPages / MINERU_MAX_PAGES_PER_FILE);
      for (let p = 0; p < partCount; p++) {
        if (options.signal?.aborted) throw new Error('已取消解析');
        const start = p * MINERU_MAX_PAGES_PER_FILE;
        const end = Math.min(totalPages, start + MINERU_MAX_PAGES_PER_FILE);
        onProgress?.(`正在自动分卷（${p + 1}/${partCount} · 第 ${start + 1}–${end} 页）…`);
        const subDoc = await PDFDocument.create();
        const indices = Array.from({ length: end - start }, (_, idx) => start + idx);
        const copied = await subDoc.copyPages(srcPdf, indices);
        for (const page of copied) subDoc.addPage(page);
        const subBytes = await subDoc.save();
        chunks.push({ name: `part_${String(p + 1).padStart(2, '0')}.pdf`, bytes: subBytes });
      }
    } else {
      chunks.push({ name: 'document.pdf', bytes: rawBytes });
    }
  } catch (err) {
    if (err instanceof Error && err.message === '已取消解析') throw err;
    // Fallback: upload original bytes directly if pdf-lib cannot inspect
    chunks.push({ name: 'document.pdf', bytes: rawBytes });
  }

  if (options.signal?.aborted) throw new Error('已取消解析');

  onProgress?.(`正在向 MinerU 申请上传通道（共 ${chunks.length} 个分卷）…`);
  const { batchId, uploadUrls } = await mineruCreateBatch(
    cleanToken,
    chunks.map((c) => c.name),
    modelVersion
  );

  for (let i = 0; i < chunks.length; i++) {
    if (options.signal?.aborted) throw new Error('已取消解析');
    onProgress?.(`正在上传至 MinerU 云端（${i + 1}/${chunks.length}）…`);
    await mineruUploadBinary(uploadUrls[i], chunks[i].bytes);
  }

  // Poll until all chunks finish
  let finalItems: MinerUExtractItem[] = [];
  const startedAt = Date.now();
  while (true) {
    if (options.signal?.aborted) throw new Error('已取消解析');
    await new Promise((r) => setTimeout(r, 3500));
    if (options.signal?.aborted) throw new Error('已取消解析');

    const items = await mineruPollBatch(cleanToken, batchId);
    const doneCount = items.filter((it) => it.state === 'done').length;
    const failed = items.find((it) => it.state === 'failed');
    if (failed) {
      throw new Error(`MinerU 解析失败：${failed.err_msg || failed.file_name}`);
    }

    let extractedPages = 0;
    let totalPages = 0;
    for (const it of items) {
      extractedPages += it.extract_progress?.extracted_pages || 0;
      totalPages += it.extract_progress?.total_pages || 0;
    }

    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    if (totalPages > 0) {
      onProgress?.(
        `MinerU 云端高精度识别中（${extractedPages}/${totalPages} 页 · ${doneCount}/${chunks.length} 卷完成 · ${elapsedSec}s）…`
      );
    } else {
      onProgress?.(`MinerU 云端排队与识别中（${doneCount}/${chunks.length} 卷完成 · ${elapsedSec}s）…`);
    }

    if (items.length >= chunks.length && doneCount === chunks.length) {
      finalItems = items;
      break;
    }
  }

  // Sort results back to chunk_1, chunk_2, ...
  finalItems.sort((a, b) => {
    const na = Number((a.data_id || '').replace(/\D+/g, '')) || 0;
    const nb = Number((b.data_id || '').replace(/\D+/g, '')) || 0;
    return na - nb;
  });

  const mdParts: string[] = [];
  for (let i = 0; i < finalItems.length; i++) {
    const zipUrl = finalItems[i].full_zip_url;
    if (!zipUrl) continue;
    onProgress?.(`正在下载并解压识别结果（${i + 1}/${finalItems.length}）…`);
    const zipBytes = await mineruDownloadZip(zipUrl);
    const zip = await JSZip.loadAsync(zipBytes);
    const mdEntry =
      zip.file('full.md') ||
      Object.values(zip.files).find((f) => !f.dir && f.name.toLowerCase().endsWith('.md'));
    if (mdEntry) {
      mdParts.push(await mdEntry.async('text'));
    }
  }

  const mergedMd = mdParts.join('\n\n').trim();
  if (!mergedMd) {
    throw new Error('MinerU 返回包中未找到有效 Markdown 文本');
  }

  onProgress?.('正在生成章节目录并入库…');
  const { book, chapters } = parseMarkdownTextToBook(
    mergedMd,
    baseName,
    'PDF · MinerU 识别',
    'pdf',
    options.chunkChars || 2500
  );
  return { book, chapters, markdownText: mergedMd };
}
