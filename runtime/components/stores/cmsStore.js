import { cmsRequest, apiErrorMessage } from "../../utils/cmsApi.js";
import { defineStore } from "pinia";
import { useLoginStore } from "./loginStore.js";
import { months } from "../lib/months.js";
import { formatFieldLabel } from "../../utils/fieldFormatting.js";

export const useCmsStore = defineStore("framecore-cms:content", {
  state: () => ({
    adminMode: false,
    tables: [],
    graphConfig: {},
    staticContentTypes: {},
    configLoaded: false,
    items: [],
    rowsLoaded: false,
    itemCopy: null,
    schema: [],
    tableId: "",
    viewMode: "",
    backupRef: null,
    showItem: 0,
    itemOpen: false,
    saveFlag: false,
    saveAllFlag: false,
    loadingFlag: true,
    editingItem: false,
    editingNewItem: false,
    inputError: false,
    errorMessage: "",
    formRefs: {},
    selectedYear: "-",
    selectedMonth: "-",
    showAs: "graph",
    sortField: "date",
    sortOrder: "asc",
    selectedTableIsStatic: false,
  }),

  getters: {
    isSingleRow() {
      return (
        this.tables.find((table) => table.id === this.tableId)?.singleRow ===
        true
      );
    },

    hasItems() {
      return this.items.length > 0;
    },

    hasSchema() {
      return this.schema.length > 0;
    },

    visibleFields() {
      return this.schema
        .filter((field) => !field.hidden)
        .map((field) => ({
          ...field,
          label: field.label || formatFieldLabel(field.name),
        }));
    },

    graphDateField() {
      const graphs = this.graphConfig[this.tableId] ?? [];
      const selectors = graphs.find((graph) => graph?.type === "selectors");
      return selectors?.dateField ?? graphs[0]?.dateField ?? "date";
    },

    dateFields() {
      return this.allDateFields.filter((field) => !field.hidden);
    },

    allDateFields() {
      return this.schema.filter(
        (field) => field.type === "date" || field.type === "dateRange",
      );
    },
  },

  actions: {
    reportError(error) {
      this.errorMessage = apiErrorMessage(error);
      if ((error.statusCode ?? error.status) === 401) {
        const loginStore = useLoginStore();
        loginStore.clear();
        loginStore.errorMessage =
          "Your session has expired. Please log in again.";
      }
    },

    async archiveItems(tableId) {
      this.errorMessage = "";
      this.loadingFlag = true;
      try {
        await cmsRequest("/cms/archive-items", {
          method: "POST",
          body: { table_id: tableId },
        });
        return true;
      } catch (error) {
        this.reportError(error);
        return false;
      } finally {
        this.loadingFlag = false;
      }
    },
    async loadTables() {
      this.errorMessage = "";
      this.loadingFlag = true;

      try {
        if (!this.configLoaded) {
          const metadata = await cmsRequest("/cms/config", {
            method: "POST",
            body: {},
          });

          this.graphConfig = metadata.graphConfig ?? {};
          this.staticContentTypes = metadata.staticContentTypes ?? {};
          this.configLoaded = true;
        }

        const tables = await cmsRequest("/cms/tables", {
          method: "POST",
          body: {},
        });
        this.tables = tables.filter(
          (table) =>
            table.viewMode !== "graph" || this.graphConfig[table.id]?.length,
        );
        return true;
      } catch (err) {
        this.reportError(err);
        return false;
      } finally {
        this.loadingFlag = false;
      }
    },

    async loadFields() {
      this.schema = [];
      this.items = [];
      this.rowsLoaded = false;
      this.formRefs = {};
      this.itemOpen = false;
      this.errorMessage = "";
      this.loadingFlag = true;

      try {
        this.schema = await cmsRequest("/cms/fields", {
          method: "POST",
          body: {
            table_id: this.tableId,
          },
        });

        this.editingItem = false;
        this.editingNewItem = false;
        this.showItem = 0;
        this.itemOpen = false;
        this.inputError = false;
        return true;
      } catch (err) {
        this.reportError(err);
        return false;
      } finally {
        this.loadingFlag = false;
      }
    },

    async loadRows(sortOrder, fieldName) {
      this.rowsLoaded = false;
      if (!this.hasSchema) return;

      this.errorMessage = "";
      this.loadingFlag = true;

      try {
        this.items = await cmsRequest("/cms/rows", {
          method: "POST",
          body: {
            table_id: this.tableId,
            field_name: fieldName,
            sort_order: sortOrder,
          },
        });
        this.rowsLoaded = true;
        return true;
      } catch (err) {
        this.reportError(err);
        return false;
      } finally {
        this.selectedTableIsStatic = this.tableId === "static_content";
        this.loadingFlag = false;
      }
    },

    cancelItem(index) {
      const items = JSON.parse(JSON.stringify(this.items));

      if (this.editingNewItem) {
        items.pop();
        this.items = items;
        this.itemOpen = false;
        this.editingNewItem = false;
        this.editingItem = false;
      } else if (index === this.showItem) {
        items[index] = this.itemCopy;
        this.items = items;
        this.itemOpen = false;
        this.editingItem = false;
      }
    },

    async saveItem(index) {
      if (index !== this.showItem) return;

      const item = this.items[index];
      const form = this.formRefs[index];

      if (!this.validateFields(item)) {
        form?.reportValidity();
        return;
      }

      this.errorMessage = "";
      this.saveFlag = true;

      try {
        const res = await cmsRequest(
          this.editingNewItem ? "/cms/add-item" : "/cms/save-item",
          {
            method: "POST",
            body: {
              item: this.items[index],
              schema: this.schema,
              table_id: this.tableId,
            },
          },
        );

        const items = JSON.parse(JSON.stringify(this.items));
        items[index] = res;

        this.items = items;
        this.itemOpen = false;
        this.editingItem = false;
        this.editingNewItem = false;
        return true;
      } catch (err) {
        this.reportError(err);
        return false;
      } finally {
        this.saveFlag = false;
      }
    },

    async saveSortOrder() {
      this.errorMessage = "";
      this.saveFlag = true;
      this.saveAllFlag = true;
      const items = JSON.parse(JSON.stringify(this.items));

      for (let [index, item] of items.entries()) {
        item.sortOrder = index.toString();
      }

      try {
        await cmsRequest("/cms/save-sort-order", {
          method: "POST",
          body: {
            items: items,
            schema: this.schema,
            table_id: this.tableId,
          },
        });

        this.itemOpen = false;
        return true;
      } catch (err) {
        this.reportError(err);
        return false;
      } finally {
        this.saveFlag = false;
        this.saveAllFlag = false;
      }
    },

    async addItems() {
      this.errorMessage = "";
      this.saveFlag = true;
      this.saveAllFlag = true;

      try {
        await cmsRequest("/cms/add-items", {
          method: "POST",
          body: {
            items: this.items,
            schema: this.schema,
            table_id: this.tableId,
          },
        });
        return true;
      } catch (err) {
        this.reportError(err);
        return false;
      } finally {
        this.itemOpen = false;
        this.saveFlag = false;
        this.saveAllFlag = false;
      }
    },

    async deleteItems() {
      this.errorMessage = "";
      this.saveFlag = true;
      this.saveAllFlag = true;

      try {
        await cmsRequest("/cms/delete-items", {
          method: "POST",
          body: {
            items: this.items,
            schema: this.schema,
            table_id: this.tableId,
          },
        });
        return true;
      } catch (err) {
        this.reportError(err);
        return false;
      } finally {
        this.itemOpen = false;
        this.saveFlag = false;
        this.saveAllFlag = false;
      }
    },

    async deleteItem(index) {
      this.errorMessage = "";
      this.saveFlag = true;

      try {
        await cmsRequest("/cms/delete-item", {
          method: "POST",
          body: {
            item: this.items[index],
            schema: this.schema,
            table_id: this.tableId,
          },
        });

        const items = JSON.parse(JSON.stringify(this.items));
        items.splice(index, 1);
        this.items = items;
        this.itemOpen = false;
        this.editingItem = false;
        return true;
      } catch (err) {
        this.reportError(err);
        return false;
      } finally {
        this.saveFlag = false;
      }
    },

    validateFields(item) {
      for (const config of this.schema) {
        if (config.hidden) continue;
        if (!config.required) continue;

        const key = config.name;
        const value = item[key];

        if (value === undefined || value === null) {
          return false;
        }

        if (typeof value === "string" && value.trim() === "") {
          return false;
        }

        if (Array.isArray(value) && value.length === 0) {
          return false;
        }

        if (
          typeof value === "object" &&
          value !== null &&
          !Array.isArray(value)
        ) {
          if (!value.name && !value.file) {
            return false;
          }
        }

        if (config.type === "checkbox" && value === false) {
          return false;
        }
      }

      return true;
    },

    selectorYears(dateFieldPath = "date") {
      const items = this.items ?? [];

      return [
        ...new Set(
          items.map((item) => {
            const dateValue = dateFieldPath
              .split(".")
              .reduce((obj, key) => obj?.[key], item);

            if (Array.isArray(dateValue)) {
              return new Date(dateValue[0]).getFullYear();
            } else {
              return new Date(dateValue).getFullYear();
            }
          }),
        ),
      ].sort();
    },

    filteredSelectItems(dateFieldPath = "date") {
      const items = this.items ?? [];

      if (
        items.length === 0 ||
        this.selectorYears(dateFieldPath).length === 0
      ) {
        return items;
      }

      const selectedYear =
        this.selectedYear === "-"
          ? this.selectorYears(dateFieldPath)[0]
          : parseInt(this.selectedYear);

      const selectedMonth =
        this.selectedMonth === "-" ? 0 : months.indexOf(this.selectedMonth);

      const startDate = new Date(selectedYear, selectedMonth, 1);

      const endYear =
        this.selectedYear === "-"
          ? this.selectorYears(dateFieldPath)[
              this.selectorYears(dateFieldPath).length - 1
            ]
          : parseInt(this.selectedYear);

      const endMonth = this.selectedMonth === "-" ? 11 : selectedMonth;

      const endDate = new Date(endYear, endMonth + 1, 0, 23, 59, 59);

      return items.filter((item) => {
        const dateValue = dateFieldPath
          .split(".")
          .reduce((obj, key) => obj?.[key], item);

        if (Array.isArray(dateValue)) {
          const itemStartDate = new Date(dateValue[0]);
          const itemEndDate = new Date(dateValue[1]);
          return itemEndDate >= startDate && itemStartDate <= endDate;
        } else {
          const itemDate = new Date(dateValue);
          return itemDate >= startDate && itemDate <= endDate;
        }
      });
    },
  },
});
