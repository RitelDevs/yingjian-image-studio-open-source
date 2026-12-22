import { ArrowUpRight, ImagePlus, Layers3, PencilLine } from 'lucide-react';
import './inspiration.css';

export default function Inspiration({ onUpload, onOpenMarket, onFocus }) {
  return <div className="inspiration-home">
    <div className="creation-shortcuts" aria-label="创作入口">
      <button onClick={onOpenMarket}><span className="shortcut-icon"><Layers3 size={20} /></span><strong>风格市场</strong><ArrowUpRight size={18} /></button>
      {onUpload ? <button onClick={onUpload}><span className="shortcut-icon"><ImagePlus size={20} /></span><strong>从参考图开始</strong><ArrowUpRight size={18} /></button>
        : <button onClick={onFocus}><span className="shortcut-icon"><PencilLine size={20} /></span><strong>从文字开始</strong><ArrowUpRight size={18} /></button>}
    </div>
  </div>;
}
