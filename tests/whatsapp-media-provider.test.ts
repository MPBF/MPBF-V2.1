import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { downloadMetaMedia, fetchPinnedMetaMedia, metaMediaUrl, publicMediaAddress, type BinaryDownload } from "../server/notifications/media-provider";
import { WHATSAPP_MEDIA_FILE_LIMIT } from "../shared/whatsapp-media";

jest.mock("node:dns/promises",()=>({lookup:jest.fn()}));
jest.mock("node:https",()=>({get:jest.fn()}));
const bytes = Buffer.from("%PDF-1.7\nsynthetic fixture only\n");
const input = {media_id:"123",phone_number_id:"456",media_type:"document",graph_version:"v23.0"};
const metadata = () => ({id:"123",url:"https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=123&hash=fixture",
  file_size:bytes.length,mime_type:"application/pdf",sha256:createHash("sha256").update(bytes).digest("hex")});
const graph = jest.fn<any>(), binary = jest.fn<BinaryDownload>();
beforeEach(()=>{
  jest.replaceProperty(process,"env",{});
  graph.mockReset().mockResolvedValue(metadata());
  binary.mockReset().mockResolvedValue({bytes,mime:"application/pdf"});
});
afterEach(()=>{jest.restoreAllMocks();});

describe("synthetic Meta media downloads; no provider network access",()=>{
  it("binds media to the configured phone, verifies type/size/hash and keeps token out of the URL",async()=>{
    const result = await downloadMetaMedia(input,{graph,binary,token:"fixture-only-token"});
    expect(result.bytes.equals(bytes)).toBe(true);
    expect(graph).toHaveBeenCalledWith("/v23.0/123?phone_number_id=456");
    expect(binary.mock.calls[0][0].href).not.toContain("fixture-only-token");
    expect(binary.mock.calls[0][1]).toBe("fixture-only-token");
  });
  it.each([
    ["image","image/png",Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0])],
    ["audio","audio/ogg",Buffer.from("OggS synthetic audio bytes")],
    ["video","video/mp4",Buffer.from([0,0,0,16,102,116,121,112,105,115,111,109])],
    ["document","application/pdf",bytes],
  ])("preserves synthetic %s bytes",async(type,mime,fixture)=>{
    graph.mockResolvedValue({...metadata(),mime_type:mime,file_size:fixture.length,
      sha256:createHash("sha256").update(fixture).digest("hex")});
    binary.mockResolvedValue({bytes:fixture,mime});
    const saved=await downloadMetaMedia({...input,media_type:type},{graph,binary,token:"fixture"});
    expect(saved.bytes.equals(fixture)).toBe(true);
  });
  it("never downloads without a project token or accepts a caller-controlled ID/path",async()=>{
    await expect(downloadMetaMedia(input,{graph,binary})).rejects.toMatchObject({code:"MEDIA_TOKEN_REQUIRED"});
    await expect(downloadMetaMedia({...input,media_id:"../me"},{graph,binary,token:"fixture"}))
      .rejects.toMatchObject({code:"INVALID_MEDIA_ID"});
    expect(graph).not.toHaveBeenCalled();expect(binary).not.toHaveBeenCalled();
  });
  it.each([
    ["oversize",{file_size:WHATSAPP_MEDIA_FILE_LIMIT+1},"FILE_TOO_LARGE"],
    ["wrong media id",{id:"999"},"INVALID_MEDIA_METADATA"],
    ["missing hash",{sha256:""},"INVALID_MEDIA_METADATA"],
    ["untrusted host",{url:"https://127.0.0.1/file"},"UNSAFE_MEDIA_URL"],
    ["active content",{mime_type:"text/html"},"UNSUPPORTED_MEDIA_TYPE"],
  ])("rejects %s before any binary request",async(_name,changes,code)=>{
    graph.mockResolvedValue({...metadata(),...changes});
    await expect(downloadMetaMedia(input,{graph,binary,token:"fixture"})).rejects.toMatchObject({code});
    expect(binary).not.toHaveBeenCalled();
  });
  it("rejects changed bytes and mismatched HTTP content type",async()=>{
    binary.mockResolvedValue({bytes:Buffer.from("different"),mime:"application/pdf"});
    await expect(downloadMetaMedia(input,{graph,binary,token:"fixture"})).rejects.toMatchObject({code:"MEDIA_INTEGRITY_FAILED"});
    binary.mockResolvedValue({bytes,mime:"text/html"});
    await expect(downloadMetaMedia(input,{graph,binary,token:"fixture"})).rejects.toMatchObject({code:"MEDIA_TYPE_MISMATCH"});
  });
  it("rejects spoofed PDF signatures even when the provider hash matches",async()=>{
    const html=Buffer.from("<html>synthetic</html>");
    graph.mockResolvedValue({...metadata(),file_size:html.length,sha256:createHash("sha256").update(html).digest("hex")});
    binary.mockResolvedValue({bytes:html,mime:"application/pdf"});
    await expect(downloadMetaMedia(input,{graph,binary,token:"fixture"})).rejects.toMatchObject({code:"MEDIA_TYPE_MISMATCH"});
  });
  it.each([
    "http://lookaside.fbsbx.com/whatsapp_business/attachments/",
    "https://lookaside.fbsbx.com.evil.example/whatsapp_business/attachments/",
    "https://lookaside.fbsbx.com@evil.example/whatsapp_business/attachments/",
    "https://user:pass@lookaside.fbsbx.com/whatsapp_business/attachments/",
    "https://lookaside.fbsbx.com:8443/whatsapp_business/attachments/",
    "https://lookaside.fbsbx.com/other",
    "https://[::1]/whatsapp_business/attachments/",
    "file:///etc/passwd",
  ])("rejects unsafe URL %s",url=>expect(()=>metaMediaUrl(url)).toThrow());
  it("rejects private, loopback, metadata, multicast and IPv6 DNS answers",()=>{
    for(const ip of ["127.0.0.1","10.1.1.1","169.254.169.254","100.64.1.1","172.31.0.1","192.168.0.1","224.0.0.1","::1","::ffff:127.0.0.1"])
      expect(publicMediaAddress(ip)).toBe(false);
    expect(publicMediaAddress("157.240.1.1")).toBe(true);
  });
  it("checks DNS before sending the bearer token",async()=>{
    (lookup as unknown as jest.Mock<any>).mockResolvedValue([{address:"127.0.0.1",family:4}]);
    await expect(fetchPinnedMetaMedia(metaMediaUrl(metadata().url),"fixture")).rejects.toMatchObject({code:"UNSAFE_MEDIA_ADDRESS"});
    expect(get).not.toHaveBeenCalled();
  });
  it.each([302,401,500])("does not follow or expose HTTP %s responses",async(status)=>{
    (lookup as unknown as jest.Mock<any>).mockResolvedValue([{address:"157.240.1.1",family:4}]);
    (get as unknown as jest.Mock).mockImplementation((_url:any,options:any,callback:any)=>{
      const req:any=new EventEmitter();req.destroy=()=>req.emit("close");
      const response:any=new EventEmitter();response.statusCode=status;response.headers={location:"http://127.0.0.1"};
      response.destroy=()=>{};
      expect(options.headers.Authorization).toBe("Bearer fixture");
      options.lookup("lookaside.fbsbx.com",{},(error:any,address:any,family:any)=>{
        expect(error).toBeNull();expect(address).toBe("157.240.1.1");expect(family).toBe(4);
      });
      queueMicrotask(()=>{callback(response);req.emit("close");});
      return req;
    });
    await expect(fetchPinnedMetaMedia(metaMediaUrl(metadata().url),"fixture")).rejects.toMatchObject({code:"MEDIA_DOWNLOAD_REJECTED"});
  });
});
