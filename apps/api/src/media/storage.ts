import { mkdir, readFile, writeFile, unlink, stat } from "node:fs/promises";
import { resolve, join } from "node:path";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  CreateBucketCommand,
} from "@aws-sdk/client-s3";
import type { Config } from "../core/config";
import { GatewayError } from "../core/errors";

export class StorageService {
  private readonly client?: S3Client;
  private readonly directory: string;
  private initialized = false;
  constructor(private readonly config: Config) {
    this.directory = resolve(config.mediaDirectory ?? ".local/media");
    if (config.storageEndpoint)
      this.client = new S3Client({
        endpoint: config.storageEndpoint,
        region: "us-east-1",
        forcePathStyle: true,
        credentials: {
          accessKeyId: config.storageAccessKey,
          secretAccessKey: config.storageSecretKey,
        },
      });
  }
  private key(key: string) {
    if (!/^(asset|upload)_[a-f0-9]{32}$/.test(key))
      throw new GatewayError(404, "not_found_error", "File not found.");
    return key;
  }
  async init() {
    if (this.initialized) return;
    if (this.client) {
      try {
        await this.client.send(
          new HeadBucketCommand({ Bucket: this.config.storageBucket }),
        );
      } catch (error: any) {
        if (error?.$metadata?.httpStatusCode !== 404) throw error;
        await this.client.send(
          new CreateBucketCommand({ Bucket: this.config.storageBucket }),
        );
      }
    } else await mkdir(this.directory, { recursive: true });
    this.initialized = true;
  }
  async put(key: string, body: Buffer, contentType: string) {
    this.key(key);
    await this.init();
    if (this.client)
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.config.storageBucket,
          Key: `media/${key}`,
          Body: body,
          ContentType: contentType,
        }),
      );
    else
      await writeFile(join(this.directory, key), body, {
        mode: 0o600,
        flag: "wx",
      });
  }
  async get(key: string): Promise<Buffer> {
    this.key(key);
    if (this.client) {
      const result = await this.client.send(
        new GetObjectCommand({
          Bucket: this.config.storageBucket,
          Key: `media/${key}`,
        }),
      );
      return Buffer.from(await result.Body!.transformToByteArray());
    }
    try {
      const path = join(this.directory, key);
      if ((await stat(path)).size > 128 * 1024 * 1024)
        throw new Error("File exceeds limit");
      return await readFile(path);
    } catch {
      throw new GatewayError(
        404,
        "not_found_error",
        "File not found or expired.",
      );
    }
  }
  async remove(key: string) {
    this.key(key);
    if (this.client)
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.config.storageBucket,
          Key: `media/${key}`,
        }),
      );
    else await unlink(join(this.directory, key)).catch(() => {});
  }
  close() {
    this.client?.destroy();
  }
}
