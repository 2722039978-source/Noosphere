import { tr } from '../../lib/language.ts';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useBackend } from '@/hooks/useBackend';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { LoadingState } from '@/components/ui/feedback';
import { Button } from '@/components/ui/button';
import { ModelSpacePage } from '@/components/workbench/ModelSpacePage';
import { modelChatDestination } from '@/features/model-lab/hub-presentation';
import { ModelConnectionWizard } from './ModelConnectionWizard';

export function LocalModelsPage() {
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const target = search.get('target') ?? '';
  const requested = search.get('model');
  const { models, modelsReady, modelsError } = useBackend();
  const workspaceId = useWorkspaceStore(state => state.activeId);
  const preferred = requested ? models.find(model => model.id === requested) : undefined;
  return <ModelSpacePage title={tr("本地模型")} actions={
    <Button asChild variant="outline" size="sm"><Link to="/models/api#model-versions">{tr("模型版本")}</Link></Button>
  }>
        {requested && !modelsReady && !modelsError ? <LoadingState label={tr("正在查找所选模型…")} /> :
          <ModelConnectionWizard key={workspaceId + ':' + (preferred?.id ?? target)} initialTarget={target} preferred={preferred} standalone onUse={model => {
            if (useWorkspaceStore.getState().activeId !== workspaceId) throw new Error(tr("工作区已切换，请重新选择模型。"));
            navigate(modelChatDestination(model));
          }} />}
  </ModelSpacePage>;
}
