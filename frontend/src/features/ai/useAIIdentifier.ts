import { useToast } from "../../components/UI";
import { requestKey } from "../../lib/api";

// Draft and navigation actions have no request error panel of their own.
export function useAIIdentifier() {
  const toast = useToast();
  return () => {
    try {
      return requestKey();
    } catch (error) {
      toast((error as Error).message, "error");
      return null;
    }
  };
}
