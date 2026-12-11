"use client";

import { useState } from "react";

// Valor editable de un dato del servidor (texto, enlace, fecha…) y lo último guardado.
// Si llega una versión nueva del servidor (otro administrador guardó y LiveRefresh
// refrescó) y aquí no hay cambios sin guardar, se adopta; si los hay, se conservan.
export function useDraft<T>(server: T, same: (a: T, b: T) => boolean = Object.is) {
    const [value, setValue] = useState(server);
    const [saved, setSaved] = useState(server);
    const [seen, setSeen] = useState(server);
    if (!same(server, seen)) {
        setSeen(server);
        setSaved(server);
        if (same(value, saved)) setValue(server);
    }
    return [value, setValue, saved, setSaved] as const;
}
