// Disposable localhost PostgreSQL only. No application credentials or imports.
import assert from "node:assert/strict";
import pg from "pg";
import ExcelJS from "exceljs";
import { DataTransferService } from "../server/data-transfer/service";
import { makeBundle } from "../server/data-transfer/files";
import { stable } from "../server/data-transfer/schema";
import type { TransferRow } from "../shared/data-transfer";

const pool = new pg.Pool({connectionString:"postgres://fixture@127.0.0.1:55483/postgres",max:3});
const namespace = "transfer_fixture";
const service = new DataTransferService(pool, namespace);
let checks=0;
function check(name:string, condition:unknown) { assert.ok(condition,name); checks++; console.log(`PASS ${name}`); }
async function preview(data:Record<string,TransferRow[]>) {
  const schema=await service.schema();
  const bundle=makeBundle(schema,data,"database");
  const file=await service.readFile(1,Buffer.from(JSON.stringify(bundle)),"synthetic.json");
  return service.preview(1,schema.version,{receipt:file.receipt!},file.tables.map(table=>({
    table:table.name,fileTable:table.name,columns:Object.fromEntries(table.headers.map(key=>[key,key])),
    matchKey:["id"],nullColumns:[],
  })),true);
}
async function reset() {
  await pool.query(`TRUNCATE ${namespace}.items,${namespace}.categories,${namespace}.customers,
    ${namespace}.data_transfer_previews,${namespace}.data_transfer_operations,
    ${namespace}.data_transfer_backups,${namespace}.data_transfer_templates CASCADE`);
}
try {
  // This schema exists solely in the explicitly fixed disposable test server.
  await pool.query(`DROP SCHEMA IF EXISTS ${namespace} CASCADE; CREATE SCHEMA ${namespace};
    CREATE TABLE ${namespace}.categories(id varchar PRIMARY KEY,name varchar NOT NULL CHECK(name<>'DB_REJECT'),parent_id varchar);
    CREATE TABLE ${namespace}.items(id varchar PRIMARY KEY,name varchar NOT NULL,category_id varchar REFERENCES ${namespace}.categories(id));
    CREATE TABLE ${namespace}.customers(id varchar PRIMARY KEY,name varchar NOT NULL);
    CREATE TABLE ${namespace}.data_transfer_previews(id uuid PRIMARY KEY,actor_id integer,document jsonb,expires_at timestamptz);
    CREATE TABLE ${namespace}.data_transfer_operations(id uuid PRIMARY KEY,actor_id integer,kind text,status text,counts jsonb,result jsonb,approval_hash text,created_at timestamptz DEFAULT clock_timestamp());
    CREATE TABLE ${namespace}.data_transfer_backups(id uuid PRIMARY KEY,actor_id integer,document jsonb,checksum text,expires_at timestamptz);
    CREATE TABLE ${namespace}.data_transfer_templates(id uuid PRIMARY KEY,actor_id integer,name text,schema_version text,mappings jsonb,created_at timestamptz DEFAULT clock_timestamp());`);

  let p=await preview({customers:[{id:"GOOD",name:"Fixture"},{id:"BAD",name:""}]});
  check("Mixed preview retains one valid and one rejected row",p.rows.filter(r=>r.status==="new").length===1&&p.rows.filter(r=>r.status==="invalid").length===1);
  let result=await service.apply(1,p.id,[],true);
  check("Invalid preview row does not block independent valid insert",result.counts.inserted===1&&result.counts.rejected===1);
  check("Only the good business record was inserted",(await pool.query(`SELECT id FROM ${namespace}.customers`)).rows[0].id==="GOOD");
  let workbook=new ExcelJS.Workbook();
  await workbook.xlsx.load(await service.rejectedReport(1,p.id,true) as any);
  check("Completed report contains the original rejected row",workbook.worksheets[0].rowCount===2&&JSON.stringify(workbook.worksheets[0].getRow(2).values).includes("BAD"));
  check("Lost-response replay returns the same result",stable(await service.apply(1,p.id,[],true))===stable(result));
  check("Retry does not insert a duplicate",(await pool.query(`SELECT count(*)::int AS n FROM ${namespace}.customers`)).rows[0].n===1);
  await assert.rejects(()=>service.apply(2,p.id,[],true),/Idempotency/); checks++;
  await assert.rejects(()=>service.apply(1,p.id,[],false),/Idempotency/); checks++;
  p=await preview({customers:[{id:"GOOD",name:"Overwritten?"}]});
  check("Existing row is skipped, never proposed as update",p.rows.length===0&&p.skippedExisting===1);
  await assert.rejects(()=>service.apply(1,p.id,[],true),/No valid new records/); checks++;
  check("Skipped existing row retains its name",(await pool.query(`SELECT name FROM ${namespace}.customers WHERE id='GOOD'`)).rows[0].name==="Fixture");

  await reset();
  p=await preview({categories:[{id:"BAD",name:""},{id:"GOOD",name:"Good"}],
    items:[{id:"CHILD",name:"Child",category_id:"BAD"}]});
  check("Preview rejects children of invalid parents",p.rows.filter(r=>r.status==="invalid").length===2);
  result=await service.apply(1,p.id,[],true);
  check("Preview dependency exclusion preserves independent insert",result.counts.inserted===1&&result.counts.rejected===2);

  await reset();
  p=await preview({categories:[{id:"BAD",name:"DB_REJECT"},{id:"CHILD",name:"Logical child",parent_id:"BAD"},{id:"GOOD",name:"Good"}],
    items:[{id:"FK_CHILD",name:"Physical child",category_id:"BAD"}]});
  check("Database-only constraint is not guessed at preview",p.rows.every(r=>r.status==="new"));
  result=await service.apply(1,p.id,[],true);
  check("Database-rejected parent excludes both logical and FK children",result.counts.inserted===1&&result.counts.rejected===3);
  check("Rejected logical reference was never persisted",(await pool.query(`SELECT count(*)::int AS n FROM ${namespace}.categories WHERE parent_id IS NOT NULL`)).rows[0].n===0);
  check("Independent category survived partial apply",(await pool.query(`SELECT id FROM ${namespace}.categories`)).rows[0].id==="GOOD");

  await reset();
  p=await preview({categories:[{id:"ZERO",name:"DB_REJECT"}]});
  result=await service.apply(1,p.id,[],true);
  check("All database rejects return rejected, not completed-success",result.status==="rejected"&&result.counts.inserted===0&&result.counts.rejected===1);
  check("All-rejected result has a downloadable report",(await service.rejectedReport(1,p.id,true)).byteLength>0);
  check("All-rejected lost-response replay remains terminal and identical",stable(await service.apply(1,p.id,[],true))===stable(result));
  check("Operation history records rejection",(await service.operations(1)).some(o=>o.id===p.id&&o.status==="rejected"));
  await pool.query(`UPDATE ${namespace}.data_transfer_previews SET expires_at=clock_timestamp()-interval '1 day' WHERE id=$1`,[p.id]);
  check("Committed replay recovers even after preview expiration",stable(await service.apply(1,p.id,[],true))===stable(result));
  p=await preview({customers:[{id:"INVALID",name:""}]});
  await assert.rejects(()=>service.apply(1,p.id,[],true),/No valid new records/); checks++;

  await reset();
  p=await preview({customers:[{id:"GOOD",name:"Good"},{id:"DUPLICATE",name:"First"},{id:"DUPLICATE",name:"Second"}]});
  check("Duplicate keys become excluded conflicts",p.rows.filter(r=>r.status==="conflict").length===2);
  result=await service.apply(1,p.id,[],true);
  check("Conflicts do not block an independent record",result.counts.inserted===1&&result.counts.rejected===2);
  await reset();
  p=await preview({customers:[{id:"GOOD",name:"Good"},{id:"SECOND",name:"Second"}]});
  await assert.rejects(()=>service.apply(1,p.id,[],false),/Explicitly confirm/); checks++;
  await assert.rejects(()=>service.apply(1,p.id,[{index:0,columns:["name"]}],true),/updates are not permitted/); checks++;
  let injected=false;
  let attempted=0;
  // Fail inside the business transaction, not before its first write.
  const failingService=new DataTransferService({
    query:(text,values)=>pool.query(text,values),
    connect:async()=>{
    const client=await pool.connect();
    const query=client.query.bind(client);
    return {release:()=>client.release(),query:async(text:string,values?:any[])=>{
      if(text.startsWith("INSERT INTO")&&text.includes('"customers"')&&++attempted===2){
        injected=true;throw Object.assign(new Error("synthetic storage unavailable"),{code:"08006"});
      }
      return query(text,values);
    }};
  }},namespace);
  await assert.rejects(()=>failingService.apply(1,p.id,[],true),/synthetic storage/); checks++;
  check("Failure was injected after a successful business insert",injected&&attempted===2);
  check("Infrastructure failure rolls business writes back",(await pool.query(`SELECT count(*)::int AS n FROM ${namespace}.customers`)).rows[0].n===0);
  // Exercise the actual ordinary-JSON upload -> receipt -> preview -> apply
  // pipeline with representative product list values, not user business data.
  await pool.query(`CREATE TABLE ${namespace}.customer_products(
    id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    customer_id varchar REFERENCES ${namespace}.customers(id),
    width numeric(10,2), thickness numeric(10,3), cutting_length_cm integer,
    density numeric(5,3), front_print_colors text[], back_print_colors text[],
    bag_weight_grams numeric, is_printed boolean DEFAULT false);
    INSERT INTO ${namespace}.customers(id,name) VALUES('C-LIST','List fixture');
    INSERT INTO ${namespace}.customer_products(id,customer_id,width) VALUES(500,'C-LIST',30);`);
  const productSchema=await service.schema();
  const productUpload=await service.readFile(1,Buffer.from(JSON.stringify([
    {id:501,customer_id:"C-LIST",width:"30.00",thickness:"20.000",cutting_length_cm:40,
      front_print_colors:['أحمر','a,b',null,'NULL','a"b','a\\b'],back_print_colors:[]},
    {id:502,customer_id:"C-LIST",width:"2.5",front_print_colors:[]},
    {id:503,customer_id:"MISSING",front_print_colors:[]},
    {id:500,customer_id:"C-LIST",width:"999",front_print_colors:[]},
  ])),"synthetic-products.json");
  const productMapping={table:"customer_products",fileTable:"file",
    columns:Object.fromEntries(productUpload.tables[0].headers.map(key=>[key,key])),
    matchKey:["id"],nullColumns:[]};
  p=await service.preview(1,productSchema.version,{receipt:productUpload.receipt!},[productMapping],true);
  check("Ordinary JSON receipt supports valid, invalid and existing products",
    p.skippedExisting===1&&p.rows.filter(r=>r.status==="new").length===1&&p.rows.filter(r=>r.status==="invalid").length===2);
  check("Product preview identifies exact dimension and relationship errors",
    p.rows.some(r=>r.errors.some(e=>e.column==="width"))&&p.rows.some(r=>r.errors.some(e=>e.column==="customer_id")));
  result=await service.apply(1,p.id,[],true);
  check("Valid product with lists persists while bad products are excluded",result.counts.inserted===1&&result.counts.rejected===2);
  const savedProduct=(await pool.query(`SELECT front_print_colors,back_print_colors,bag_weight_grams,is_printed
    FROM ${namespace}.customer_products WHERE id=501`)).rows[0];
  check("Database preserves Unicode, escapes, nulls and empty lists",
    JSON.stringify(savedProduct.front_print_colors)===JSON.stringify(['أحمر','a,b',null,'NULL','a"b','a\\b'])&&
    JSON.stringify(savedProduct.back_print_colors)==="[]");
  check("Product calculated fields remain server authoritative",Number(savedProduct.bag_weight_grams)>0&&savedProduct.is_printed===false);
  check("Product retry returns identical result without duplicates",stable(await service.apply(1,p.id,[],true))===stable(result)&&
    (await pool.query(`SELECT count(*)::int AS n FROM ${namespace}.customer_products`)).rows[0].n===2);
  check("Existing product was never overwritten",(await pool.query(`SELECT width::text AS width FROM ${namespace}.customer_products WHERE id=500`)).rows[0].width==="30.00");
  workbook=new ExcelJS.Workbook();
  await workbook.xlsx.load(await service.rejectedReport(1,p.id,true) as any);
  check("Product rejected report keeps only the two rejected records",workbook.worksheets[0].rowCount===3);
  console.log(`Verified ${checks} partial-import transaction checks using disposable PostgreSQL only.`);
} finally {
  await pool.query(`DROP SCHEMA IF EXISTS ${namespace} CASCADE`).catch(()=>{});
  await pool.end();
}
