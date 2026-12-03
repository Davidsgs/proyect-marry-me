import { ArrowUpRight } from "lucide-react";

// Crédito del desarrollo al pie de cada pantalla. Toma el color del texto de su
// fondo (currentColor). Al pasar el cursor: el subrayado se dibuja de izquierda a
// derecha y la flecha se asoma hacia afuera.
export function PoweredBy({ className = "" }: { className?: string }) {
    return (
        <a
            href="https://nosterlabs.com/"
            target="_blank"
            rel="noopener noreferrer"
            className={`group inline-flex items-center gap-1 min-h-11 px-2 rounded-lg font-sans text-xs tracking-wide opacity-80 hover:opacity-100 focus-visible:opacity-100 transition-opacity ${className}`}
        >
            Powered By
            <span className="relative font-semibold">
                Nosterlabs
                <span
                    aria-hidden
                    className="absolute inset-x-0 -bottom-0.5 h-px origin-left scale-x-0 bg-current transition-transform duration-300 ease-out group-hover:scale-x-100 group-focus-visible:scale-x-100 motion-reduce:transition-none"
                />
            </span>
            <ArrowUpRight
                aria-hidden
                className="w-3.5 h-3.5 transition-transform duration-300 ease-out group-hover:translate-x-0.5 group-hover:-translate-y-0.5 motion-reduce:transition-none"
            />
            <span className="sr-only">(se abre en otra pestaña)</span>
        </a>
    );
}
