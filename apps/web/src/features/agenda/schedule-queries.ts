import { useQuery } from "@tanstack/react-query";
import * as schedule from "../../lib/api/schedule";

export const agendaPageSize = 30;

export function useScheduleCatalog() {
  const services = useQuery({
    queryKey: schedule.scheduleKeys.resource("services"),
    queryFn: schedule.listClinicServices,
  });
  const locations = useQuery({
    queryKey: schedule.scheduleKeys.resource("locations"),
    queryFn: schedule.listClinicLocations,
  });
  return { services, locations };
}
