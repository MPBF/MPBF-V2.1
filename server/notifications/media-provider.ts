import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { BlockList, isIPv4 } from "node:net";
import { WHATSAPP_MEDIA_FILE_LIMIT } from "../../shared/whatsapp-media";
import { graphCall, type GraphCall } from "./provider";

export class MediaError extends Error {
  constructor(public code: string) { super("WhatsApp attachment unavailable"); }
}
export const mediaErrorCode = (error: unknown) => error instanceof MediaError ? error.code : "MEDIA_UNAVAILABLE";

// Exact provider host and path only. Never accept a webhook link or an arbitrary
// URL, redirect, port, credential, local DNS answer or IPv4-mapped IPv6 address.
export function metaMediaUrl(raw: unknown) {
  let url: URL;
  try { url = new URL(String(raw)); } catch { throw new MediaError("UNSAFE_MEDIA_URL"); }
  if (url.protocol !== "https:" || url.hostname !== "lookaside.fbsbx.com" || url.port
    || url.username || url.password || url.hash || url.pathname !== "/whatsapp_business/attachments/")
    throw new MediaError("UNSAFE_MEDIA_URL");
  return url;
}
const privateNetworks = new BlockList();
for (const [ip, bits] of [
  ["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],["169.254.0.0",16],
  ["172.16.0.0",12],["192.0.0.0",24],["192.0.2.0",24],["192.168.0.0",16],
  ["198.18.0.0",15],["198.51.100.0",24],["203.0.113.0",24],["224.0.0.0",3],
] as const) privateNetworks.addSubnet(ip,bits,"ipv4");
export const publicMediaAddress = (address: string) => isIPv4(address)
  && !privateNetworks.check(address,"ipv4");

export type BinaryDownload = (url: URL, token: string) => Promise<{ bytes: Buffer; mime: string }>;
export const fetchPinnedMetaMedia: BinaryDownload = async (url, token) => {
  metaMediaUrl(url.href);
  const addresses = await lookup(url.hostname,{all:true,family:4});
  if (!addresses.length || addresses.some(a => !publicMediaAddress(a.address)))
    throw new MediaError("UNSAFE_MEDIA_ADDRESS");
  const address = addresses[0].address;
  return new Promise((resolve,reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const request = get(url,{
      family:4, agent:false,
      lookup: (_host,_options,callback) => callback(null,address,4),
      headers:{Authorization:`Bearer ${token}`,"Accept-Encoding":"identity"},
    },response => {
      if (response.statusCode !== 200) {
        response.destroy();
        reject(new MediaError("MEDIA_DOWNLOAD_REJECTED"));
        return;
      }
      const length = Number(response.headers["content-length"]);
      if (Number.isFinite(length) && length > WHATSAPP_MEDIA_FILE_LIMIT) {
        response.destroy(); reject(new MediaError("FILE_TOO_LARGE")); return;
      }
      response.on("data",(chunk: Buffer) => {
        size += chunk.length;
        if (size > WHATSAPP_MEDIA_FILE_LIMIT) {
          response.destroy(new MediaError("FILE_TOO_LARGE"));
        } else chunks.push(chunk);
      });
      response.on("error",reject);
      response.on("end",() => resolve({bytes:Buffer.concat(chunks),mime:String(response.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase()}));
    });
    // Overall deadline, not merely a socket-idle timeout.
    const deadline = setTimeout(() => request.destroy(new MediaError("MEDIA_TIMEOUT")),30000);
    request.on("close",() => clearTimeout(deadline));
    request.on("error",reject);
  });
};

const MIME_TYPES: Record<string, readonly string[]> = {
  image:["image/jpeg","image/png","image/webp"],
  audio:["audio/aac","audio/mp4","audio/mpeg","audio/amr","audio/ogg"],
  video:["video/mp4","video/3gpp"],
  document:["application/pdf","text/plain","application/msword","application/vnd.ms-excel","application/vnd.ms-powerpoint",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
};
export function allowedMediaMime(type: string, mime: string) {
  return !!MIME_TYPES[type]?.includes(mime);
}
function signatureMatches(mime: string, b: Buffer) {
  const starts = (...v: number[]) => v.every((n,i) => b[i] === n);
  if (mime === "image/png") return starts(137,80,78,71,13,10,26,10);
  if (mime === "image/jpeg") return starts(255,216,255);
  if (mime === "image/webp") return b.toString("ascii",0,4)==="RIFF" && b.toString("ascii",8,12)==="WEBP";
  if (mime === "application/pdf") return b.toString("ascii",0,5)==="%PDF-";
  if (mime === "audio/ogg") return b.toString("ascii",0,4)==="OggS";
  if (mime === "audio/amr") return b.toString("ascii",0,5)==="#!AMR";
  if (["audio/mp4","video/mp4","video/3gpp"].includes(mime)) return b.toString("ascii",4,8)==="ftyp";
  if (mime === "audio/mpeg") return b.toString("ascii",0,3)==="ID3" || (b[0]===255 && (b[1]&224)===224);
  if (mime === "audio/aac") return b[0]===255 && (b[1]&246)===240;
  if (mime.includes("openxmlformats")) return starts(80,75,3,4);
  if (["application/msword","application/vnd.ms-excel","application/vnd.ms-powerpoint"].includes(mime))
    return starts(208,207,17,224,161,177,26,225);
  if (mime === "text/plain") return !b.includes(0);
  return false;
}

export async function downloadMetaMedia(input: {media_id: string; phone_number_id: string; media_type: string; graph_version: string},
  deps: { graph?: GraphCall; binary?: BinaryDownload; token?: string } = {}) {
  if (!/^\d{1,40}$/.test(input.media_id) || !/^\d{1,40}$/.test(input.phone_number_id)
    || !/^v\d{2}\.0$/.test(input.graph_version)) throw new MediaError("INVALID_MEDIA_ID");
  // Connector proxy is Graph-only. Never send its credentials to a CDN or use
  // an unauthenticated URL fallback when a project media token is unavailable.
  const token = deps.token ?? process.env.META_ACCESS_TOKEN;
  if (!token) throw new MediaError("MEDIA_TOKEN_REQUIRED");
  const metadata = await (deps.graph ?? graphCall)(
    `/${input.graph_version}/${input.media_id}?phone_number_id=${input.phone_number_id}`);
  if (String(metadata?.id) !== input.media_id || !Number.isSafeInteger(metadata?.file_size) || metadata.file_size < 1)
    throw new MediaError("INVALID_MEDIA_METADATA");
  if (metadata.file_size > WHATSAPP_MEDIA_FILE_LIMIT) throw new MediaError("FILE_TOO_LARGE");
  const mime = String(metadata.mime_type ?? "").split(";")[0].trim().toLowerCase();
  if (!allowedMediaMime(input.media_type,mime)) throw new MediaError("UNSUPPORTED_MEDIA_TYPE");
  if (!/^[a-f0-9]{64}$/i.test(metadata.sha256 ?? "")) throw new MediaError("INVALID_MEDIA_METADATA");
  const url = metaMediaUrl(metadata.url);
  const result = await (deps.binary ?? fetchPinnedMetaMedia)(url,token);
  if (!result.bytes.length || result.bytes.length > WHATSAPP_MEDIA_FILE_LIMIT) throw new MediaError("FILE_TOO_LARGE");
  const sha256 = createHash("sha256").update(result.bytes).digest("hex");
  if (result.bytes.length !== metadata.file_size || sha256 !== metadata.sha256.toLowerCase())
    throw new MediaError("MEDIA_INTEGRITY_FAILED");
  if (result.mime !== mime || !signatureMatches(mime,result.bytes)) throw new MediaError("MEDIA_TYPE_MISMATCH");
  return {bytes:result.bytes,mime,sha256};
}
