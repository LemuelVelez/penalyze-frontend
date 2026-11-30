import { json, finalAttendanceJson, type MasterlistRow } from "./masterlist";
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
export function getAttendanceDiscrepancies(filters:DiscrepancyFilters,signal?:AbortSignal){const params=new URLSearchParams();for(const [k,v] of Object.entries(filters))if(v!==undefined&&v!=="")params.set(k,String(v));return finalAttendanceJson<DiscrepancyResponse>(`${base}?${params}`,signal);}
function send<T>(path:string,body:object,method="POST",signal?:AbortSignal){return json<T>(base+path,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal});}
export const resolveDiscrepancies=(schoolYearId:string,items:ResolutionItem[])=>send<ResolutionResult>("/resolve",{schoolYearId,items});
export const planRecommended=(schoolYearId:string,issue:string,importId:string)=>send<{plan:PlanItem[];remaining:number}>("/resolve-recommended",{schoolYearId,issue,importId,dryRun:true});
export const applyRecommended=(schoolYearId:string,issue:string,importId:string)=>send<ResolutionResult&{remaining:number}>("/resolve-recommended",{schoolYearId,issue,importId,dryRun:false});
export const reviewDiscrepancy=(schoolYearId:string,identity:Omit<ResolutionItem,"studentNumber">,decision:"confirmed"|"ignored",note?:string)=>send<unknown>("/review",{schoolYearId,...identity,decision,note});
export const reopenDiscrepancy=(schoolYearId:string,identity:Omit<ResolutionItem,"studentNumber">)=>send<unknown>("/review",{schoolYearId,...identity},"DELETE");
export function scanDiscrepancyFiles(files:File[],college:string,schoolYearId:string,signal?:AbortSignal){const form=new FormData();for(const file of files)form.append("files",file);form.append("college",college);form.append("schoolYearId",schoolYearId);return json<ScanFile[]>(base+"/scan-files",{method:"POST",body:form,signal});}
export const scanRepositoryDiscrepancies=(uploadIds:string[],college:string,schoolYearId:string,signal?:AbortSignal)=>send<ScanFile[]>("/scan-repository",{uploadIds,college,schoolYearId},"POST",signal);
