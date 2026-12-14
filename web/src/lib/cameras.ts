import { useQuery } from "@tanstack/react-query";
import { get, type Camera } from "./api";

export function useCameras(refetchInterval?: number) {
  return useQuery({ queryKey: ["cameras"], queryFn: () => get<Camera[]>("/api/cameras"), staleTime: 60_000, refetchInterval });
}
