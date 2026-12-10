import { Link } from "react-router-dom";
import {
  useExperienceStore,
  type GraphicsMode,
} from "@/stores/experience-store";
import { useThemeStore, type Theme } from "@/stores/theme-store";
import type { MotionMode, GlassMode } from "@/stores/experience-preferences";
import { Surface } from "@/components/ui/surface";
export function ExperienceSettings() {
  const { theme, setTheme } = useThemeStore();
  const { glass, motion, graphics, boot, update } = useExperienceStore();
  return (
    <Surface className="ns-experience-settings px-6 py-5">
      <div>
        <h2 className="text-[15px] font-semibold">外观与动效偏好</h2>
        <p className="mt-1 text-[13px] text-text-3">
          启动时恢复最近项目与对话。可以从这里浏览三维档案。
        </p>
      </div>
      <div className="ns-preference-row">
        <label htmlFor="theme-mode">主题模式</label>
        <select
          id="theme-mode"
          value={theme}
          onChange={(e) => setTheme(e.target.value as Theme)}
        >
          <option value="system">跟随系统</option>
          <option value="light">浅色</option>
          <option value="dark">深色</option>
        </select>
      </div>
      <div className="ns-preference-row">
        <label htmlFor="glass-mode">玻璃材质</label>
        <select
          id="glass-mode"
          value={glass}
          onChange={(e) => update({ glass: e.target.value as GlassMode })}
        >
          <option value="rich">液态毛玻璃</option>
          <option value="subtle">轻透磨砂</option>
          <option value="solid">实体高对比</option>
        </select>
      </div>
      <div className="ns-preference-row">
        <label htmlFor="motion-mode">动效风格</label>
        <select
          id="motion-mode"
          value={motion}
          onChange={(e) => update({ motion: e.target.value as MotionMode })}
        >
          <option value="full">完整灵动</option>
          <option value="simple">精简动效</option>
          <option value="off">减弱动态</option>
        </select>
      </div>
      <Link to="/home" className="text-sm underline underline-offset-4">
        预览功能介绍
      </Link>
      <div className="ns-preference-row">
        <label htmlFor="graphics-mode">
          三维画质
          <small>
            自动模式根据实际帧间隔调整；三维静止后休眠，界面保持轻量动效
          </small>
        </label>
        <select
          id="graphics-mode"
          value={graphics}
          onChange={(event) =>
            update({ graphics: event.target.value as GraphicsMode })
          }
        >
          <option value="auto">自动调整</option>
          <option value="high">精细 · 清晰光影</option>
          <option value="low">节能 · 保留清晰度</option>
          <option value="off">关闭 · 二维档案</option>
        </select>
      </div>
      <div className="ns-preference-row">
        <label htmlFor="boot-motion">档案预览过渡</label>
        <input
          id="boot-motion"
          type="checkbox"
          checked={boot}
          onChange={(event) => update({ boot: event.target.checked })}
        />
      </div>
    </Surface>
  );
}
