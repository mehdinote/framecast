import { BlobNotFoundError, BlobPreconditionFailedError, del, get, head, issueSignedToken, list, presignUrl, put, type IssuedSignedToken } from "@vercel/blob";
import { handleUploadPresigned, type HandleUploadPresignedBody } from "@vercel/blob/client";

export class ConflictError extends Error {}

export interface StoredObject {
  pathname: string;
  etag: string;
  size: number;
  uploadedAt?: Date;
}

export interface CloudStore {
  read(pathname: string): Promise<{ data: string; etag: string } | null>;
  write(pathname: string, data: string, etag: string | null): Promise<string>;
  list(prefix: string): Promise<StoredObject[]>;
  info(pathname: string): Promise<(StoredObject & { contentType: string }) | null>;
  prefixBytes(pathname: string): Promise<Buffer | null>;
  remove(pathnames: string[]): Promise<void>;
  mediaUrl(pathname: string, download: boolean): Promise<string>;
  authorizeUpload(request: Request, body: unknown, pathname: string, contentType: string, maximumSize: number): Promise<unknown>;
}

export function createBlobStore(): CloudStore {
  let readToken: Promise<IssuedSignedToken> | null = null;
  let readTokenExpiry = 0;

  async function getReadToken() {
    if (!readToken || Date.now() > readTokenExpiry - 10 * 60 * 1000) {
      readTokenExpiry = Date.now() + 60 * 60 * 1000;
      readToken = issueSignedToken({ pathname: "*", operations: ["get"], validUntil: readTokenExpiry });
      readToken.catch(() => { readToken = null; });
    }
    return readToken;
  }

  return {
    async read(pathname) {
      const result = await get(pathname, { access: "private", useCache: false });
      if (!result || result.statusCode !== 200) return null;
      return { data: await new Response(result.stream).text(), etag: result.blob.etag };
    },
    async write(pathname, data, etag) {
      try {
        const result = await put(pathname, data, {
          access: "private",
          contentType: "application/json",
          addRandomSuffix: false,
          ...(etag === null ? { allowOverwrite: false } : { allowOverwrite: true, ifMatch: etag }),
        });
        return result.etag;
      } catch (error) {
        if (error instanceof BlobPreconditionFailedError) throw new ConflictError();
        if (etag === null) {
          const existing = await get(pathname, { access: "private", useCache: false });
          if (existing) {
            await existing.stream?.cancel();
            throw new ConflictError();
          }
        }
        throw error;
      }
    },
    async list(prefix) {
      const objects: StoredObject[] = [];
      let pageToken: string | undefined;
      do {
        const page = await list({ prefix, pageToken, limit: 1000 });
        objects.push(...page.blobs);
        pageToken = page.hasMore ? page.pageToken : undefined;
      } while (pageToken);
      return objects;
    },
    async info(pathname) {
      try {
        const h = await head(pathname);
        return { pathname: h.pathname, etag: h.etag, size: h.size, contentType: h.contentType, uploadedAt: h.uploadedAt };
      } catch (error) {
        if (error instanceof BlobNotFoundError) return null;
        throw error;
      }
    },
    async prefixBytes(pathname) {
      const result = await get(pathname, { access: "private", useCache: false, headers: { Range: "bytes=0-15" } });
      if (!result || result.statusCode !== 200) return null;
      const reader = result.stream.getReader();
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        while (length < 16) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          length += value.length;
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      return Buffer.concat(chunks).subarray(0, 16);
    },
    async remove(pathnames) {
      if (pathnames.length) await del(pathnames);
    },
    async mediaUrl(pathname, download) {
      const token = await getReadToken();
      const { presignedUrl } = await presignUrl(token, {
        operation: "get",
        pathname,
        access: "private",
        validUntil: Date.now() + 5 * 60 * 1000,
      });
      if (!download) return presignedUrl;
      const url = new URL(presignedUrl);
      url.searchParams.set("download", "1");
      return url.toString();
    },
    async authorizeUpload(request, body, pathname, contentType, maximumSize) {
      return handleUploadPresigned({
        request,
        body: body as HandleUploadPresignedBody,
        // Uploads are finalized by the publishing request; completion callbacks are not accepted.
        webhookPublicKey: process.env.BLOB_WEBHOOK_PUBLIC_KEY || "unused-completion-callbacks",
        async getSignedToken() {
          const validUntil = Date.now() + 60 * 60 * 1000;
          const token = await issueSignedToken({
            pathname,
            operations: ["put"],
            validUntil,
            allowedContentTypes: [contentType],
            maximumSizeInBytes: maximumSize,
          });
          return {
            token,
            urlOptions: {
              validUntil,
              allowedContentTypes: [contentType],
              maximumSizeInBytes: maximumSize,
              addRandomSuffix: false,
              allowOverwrite: false,
            },
          };
        },
      });
    },
  };
}
