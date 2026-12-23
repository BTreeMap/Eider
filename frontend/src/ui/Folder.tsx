import { Archive, ChevronRight } from "lucide-react";
import { Tile } from "#kit/Tile.tsx";

// The row under a list that leads to what was archived from it.
export function Folder({ count, onOpen }: { count: number; onOpen: () => void }) {
    return (
        <li>
            <button type="button" className="setting" onClick={onOpen}>
                <Tile icon={Archive} />
                <span className="grow">Archived</span>
                <span className="soft line">
                    {count}
                    <ChevronRight size={20} aria-hidden />
                </span>
            </button>
        </li>
    );
}
