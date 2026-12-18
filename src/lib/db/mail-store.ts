export interface MailStore {
  stats(owner:string):Promise<{
    totalGmail:number; enriched:number; chunked:number; embedded:number;
    entityMentions:number; topicTags:number; gmailCategoryTags:number;
    withSummary:number; gmailLinks:number;
  }>;
  classified(owner:string, ids:string[]):Promise<{
    id:string;source:string;source_id:string;title:string;metadata:string|null;
  }[]>;
}
