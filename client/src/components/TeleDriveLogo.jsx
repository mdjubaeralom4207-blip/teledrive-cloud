import React from 'react';
import { Send } from 'lucide-react';

export default function TeleDriveLogo({ size = 'md', showBadge = true, darkText = false }) {
  const iconBox = size === 'lg' ? 'w-11 h-11 rounded-2xl' : size === 'sm' ? 'w-8 h-8 rounded-xl' : 'w-9 h-9 rounded-xl';
  const iconSize = size === 'lg' ? 'w-5 h-5' : size === 'sm' ? 'w-4 h-4' : 'w-4 h-4';
  const textSize = size === 'lg' ? 'text-2xl' : size === 'sm' ? 'text-base' : 'text-lg';

  return (
    <div className="inline-flex items-center gap-2.5 select-none">
      <div className={`${iconBox} bg-gradient-to-br from-blue-500 to-blue-700 flex items-center justify-center shadow-lg shadow-blue-600/30 text-white`}>
        <Send className={`${iconSize} -translate-x-0.5 translate-y-0.5`} />
      </div>
      <div className="flex items-center gap-1.5">
        <span className={`${textSize} font-extrabold tracking-tight ${darkText ? 'text-slate-900 dark:text-white' : 'text-white'}`}>
          TeleDrive
        </span>
        {showBadge && (
          <span className="px-1.5 py-0.5 text-[10px] font-bold tracking-wider uppercase rounded bg-blue-600/20 text-blue-400 border border-blue-500/30">
            CLOUD
          </span>
        )}
      </div>
    </div>
  );
}
