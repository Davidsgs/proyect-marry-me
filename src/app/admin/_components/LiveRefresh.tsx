"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { getLiveVersion } from "@/app/actions/live";

const EVERY_MS = 5000;

// Cambios de otros administradores casi en tiempo real: mientras la pestaña está
// visible, cada 5 s pregunta si hubo un guardado (y al volver a la pestaña); si lo
// hubo, refresca los datos de la página. Lo que se está escribiendo y los modales
// abiertos se conservan.
export default function LiveRefresh() {
    const router = useRouter();

    useEffect(() => {
        let last: number | null = null;
        let busy = false;

        async function check() {
            if (busy || document.visibilityState !== "visible") return;
            busy = true;
            try {
                const version = await getLiveVersion();
                if (last !== null && version !== last) router.refresh();
                last = version;
            } catch {
                // Sin conexión o sesión vencida: se reintenta en la próxima vuelta.
            } finally {
                busy = false;
            }
        }

        check();
        const id = setInterval(check, EVERY_MS);
        document.addEventListener("visibilitychange", check);
        window.addEventListener("focus", check);
        return () => {
            clearInterval(id);
            document.removeEventListener("visibilitychange", check);
            window.removeEventListener("focus", check);
        };
    }, [router]);

    return null;
}
