import { useMutation, type UseMutationOptions } from "@tanstack/react-query";
import { useOnlineStatus } from "../platform/offlineCache";
import { canWrite } from "../platform/writePolicy";

export function useWriteMutation<
  TData = unknown,
  TError = Error,
  TVariables = void,
  TContext = unknown,
>(options: UseMutationOptions<TData, TError, TVariables, TContext>) {
  const mutation = useMutation(options);
  const online = useOnlineStatus();
  return { ...mutation, disabled: mutation.isPending || !online || !canWrite() };
}
