import { json, finalAttendanceJson, type MasterlistRow } from "./masterlist";
import { getApiBaseUrl, checkUnauthorized } from "./auth";
import { responseError } from "./http";
import { readProgressStream } from "./progressStream";
export type DiscrepancyProgress={completed:number;total:number;percent:number;message:string};
export type ProgressListener=(progress:DiscrepancyProgress)=>void;
async function stream<T>(path:string,init:RequestInit,onProgress?:ProgressListener):Promise<T>{
  const headers=new Headers(init.headers);headers.set("Accept","application/x-ndjson");headers.set("X-Penalyze-Request","1");
  const response=checkUnauthorized(await fetch(`${getApiBaseUrl()}${path}`,{...init,headers,credentials:"include"}));
  if(!response.ok)throw responseError(response,await response.json().catch(()=>null),"Discrepancy operation failed.");
  if(!response.headers.get("content-type")?.includes("application/x-ndjson"))return response.json() as Promise<T>;
  const result=await readProgressStream<DiscrepancyProgress,T>(response,onProgress,{missingSuccessMessage:"Connection closed before completion was confirmed. Refresh before retrying."});
  if(result.data===undefined)throw new Error("Operation finished without a result.");return result.data;
}
export const DISCREPANCIES_UPDATED_EVENT="penalyze:attendance-discrepancies-updated";
export type Confidence="high"|"medium"|"low";
export type Profile={studentId:string;name:string;college?:string|null;program?:string|null;yearLevel?:string|null};
export type Suggestion=MasterlistRow&{full_name:string;score:number;confidence:Confidence;match_reasons:string[]};
export type Discrepancy={original:Profile;current:Profile;issues:string[];severity:string;suggestions:Suggestion[];recommendedStudentNumber:string|null;recommendationConfidence:Confidence|null};
export type SavedDiscrepancy=Discrepancy&{key:string;schoolYearId:string;recordCount:number;uploadedCount:number;manualCount:number;masterlistStatuses:string[];reviewStatus:"open"|"resolved";decision:string|null;note:string|null;imports:{importId:string;fileName:string;collegeLabel:string|null;eventName:string|null;eventDate:string|null;recordCount:number}[]};
export type ScannedRow=Discrepancy&{rowNumber:number;masterlist_status?:string};
export type ScanFile={fileName:string;previewError?:string;schoolYearId:string;rows:ScannedRow[]};
export type DiscrepancyFilters={schoolYearId:string;status?:string;issue?:string;importId?:string;college?:string;search?:string;limit?:number;offset?:number};
export type DiscrepancyResponse={hasMasterlist:boolean;summary:{byIssue:Record<string,number>;open:number;resolved:number;highConfidence:number};imports:{importId:string;fileName:string;eventName:string|null;openCount:number}[];rows:SavedDiscrepancy[];total:number};
export type ResolutionItem={originalStudentId:string;originalName:string;studentNumber:string};
export type ResolutionResult={resolved:number;skipped:(ResolutionItem&{reason:string})[];recordsUpdated:number};
export type PlanItem=ResolutionItem&{recordCount:number};
const base="/api/attendance/discrepancies";
export function getAttendanceDiscrepancies(filters:DiscrepancyFilters,signal?:AbortSignal,onProgress?:ProgressListener){const params=new URLSearchParams();for(const [k,v] of Object.entries(filters))if(v!==undefined&&v!=="")params.set(k,String(v));return onProgress?stream<DiscrepancyResponse>(`${base}?${params}`,{signal},onProgress):finalAttendanceJson<DiscrepancyResponse>(`${base}?${params}`,signal);}
function send<T>(path:string,body:object,method="POST",signal?:AbortSignal){return json<T>(base+path,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal});}
function streamSend<T>(path:string,body:object,onProgress?:ProgressListener,method="POST"){return stream<T>(base+path,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)},onProgress);}
export const resolveDiscrepancies=(schoolYearId:string,items:ResolutionItem[],onProgress?:ProgressListener)=>streamSend<ResolutionResult>("/resolve",{schoolYearId,items},onProgress);
export const planRecommended=(schoolYearId:string,issue:string,importId:string,onProgress?:ProgressListener)=>streamSend<{plan:PlanItem[];remaining:number}>("/resolve-recommended",{schoolYearId,issue,importId,dryRun:true},onProgress);
export const applyRecommended=(schoolYearId:string,issue:string,importId:string,approved:ResolutionItem[])=>send<ResolutionResult&{remaining:number}>("/resolve-approved",{schoolYearId,issue,importId,dryRun:false,approved});
export const reviewDiscrepancy=(schoolYearId:string,identity:Omit<ResolutionItem,"studentNumber">,decision:"confirmed"|"ignored",note?:string,onProgress?:ProgressListener)=>streamSend<ResolutionResult|{ok:true}>("/review",{schoolYearId,...identity,decision,note},onProgress);
export const reopenDiscrepancy=(schoolYearId:string,identity:Omit<ResolutionItem,"studentNumber">,onProgress?:ProgressListener)=>streamSend<{ok:true}>("/review",{schoolYearId,...identity},onProgress,"DELETE");
export function scanDiscrepancyFiles(files:File[],college:string,schoolYearId:string,signal?:AbortSignal,onProgress?:ProgressListener){const form=new FormData();for(const file of files)form.append("files",file);form.append("college",college);form.append("schoolYearId",schoolYearId);return stream<ScanFile[]>(base+"/scan-files",{method:"POST",body:form,signal},onProgress);}
export const scanRepositoryDiscrepancies=(uploadIds:string[],college:string,schoolYearId:string,signal?:AbortSignal,onProgress?:ProgressListener)=>stream<ScanFile[]>(base+"/scan-repository",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({uploadIds,college,schoolYearId}),signal},onProgress);
