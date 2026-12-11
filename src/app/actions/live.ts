"use server";

import { auth } from "@/auth";
import { hasPermission } from "@/lib/permissions";
import { cachedLiveVersion } from "@/lib/data";

/** Marca de la última escritura (ver LIVE_TAGS); el panel la consulta para traer cambios de otros. */
export async function getLiveVersion() {
    const session = await auth();
    if (!hasPermission(session?.user?.permissions, "admin.dashboard")) throw new Error("Sin permisos");
    return cachedLiveVersion();
}
