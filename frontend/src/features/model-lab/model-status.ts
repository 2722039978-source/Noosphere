import { tr } from '../../lib/language.ts';
import type {ModelConfig} from '@/lib/api';
export function modelStatus(model:ModelConfig,check?:string,running=false){
 if(model.enabled===false)return {label:tr("已禁用"),detail:tr("此连接不接受新请求"),state:'disabled'};
 if(running)return {label:tr("正在运行"),detail:tr("目标会话正在执行推理或 Agent 任务"),state:'running'};
 if(check?.startsWith(tr("连接失败")))return {label:tr("连接失败"),detail:check,state:'failed'};
 if(check === tr("正在测试连接…") || check?.startsWith(tr("正在")))return {label:tr("正在验证"),detail:tr("正在向 Provider 验证连接"),state:'checking'};
 if(check?.startsWith(tr("已验证")))return {label:tr("已验证"),detail:tr("最近一次连接验证成功"),state:'verified'};
 return {label:tr("已配置"),detail:tr("尚未验证连接；不代表模型正在运行"),state:'configured'};
}
